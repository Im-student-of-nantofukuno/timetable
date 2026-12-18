/**
 * Firebase Functions v2 API migration.
 *
 * Replaces the Cloudflare Pages Functions runtime while keeping
 * Supabase Auth, admin_profiles authorization, and GAS proxy behavior.
 *
 * Required secrets (functions/.secret.local for emulator):
 *   SUPABASE_URL
 *   SUPABASE_ANON_KEY
 *   SUPABASE_SERVICE_ROLE_KEY
 *   GAS_API_URL
 *   GAS_READ_SECRET
 *   GAS_WRITE_SECRET
 */

const { setGlobalOptions } = require("firebase-functions");
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");

setGlobalOptions({ maxInstances: 10 });

const SUPABASE_URL = defineSecret("SUPABASE_URL");
const SUPABASE_ANON_KEY = defineSecret("SUPABASE_ANON_KEY");
const SUPABASE_SERVICE_ROLE_KEY = defineSecret("SUPABASE_SERVICE_ROLE_KEY");
const GAS_API_URL = defineSecret("GAS_API_URL");
const GAS_READ_SECRET = defineSecret("GAS_READ_SECRET");
const GAS_WRITE_SECRET = defineSecret("GAS_WRITE_SECRET");

const SUPABASE_SECRETS = [
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY,
];

const TIMETABLE_SECRETS = [
  ...SUPABASE_SECRETS,
  GAS_API_URL,
  GAS_READ_SECRET,
];

const CHANGE_SECRETS = [
  ...SUPABASE_SECRETS,
  GAS_API_URL,
  GAS_WRITE_SECRET,
];

const ALL_SECRETS = [
  ...SUPABASE_SECRETS,
  GAS_API_URL,
  GAS_READ_SECRET,
  GAS_WRITE_SECRET,
];

function getConfig() {
  return {
    SUPABASE_URL: SUPABASE_URL.value(),
    SUPABASE_ANON_KEY: SUPABASE_ANON_KEY.value(),
    SUPABASE_SERVICE_ROLE_KEY: SUPABASE_SERVICE_ROLE_KEY.value(),
    GAS_API_URL: GAS_API_URL.value(),
    GAS_READ_SECRET: GAS_READ_SECRET.value(),
    GAS_WRITE_SECRET: GAS_WRITE_SECRET.value(),
  };
}

function json(res, data, status = 200) {
  res.status(status);
  res.set("Content-Type", "application/json; charset=utf-8");
  res.set("Cache-Control", "no-store");
  res.send(JSON.stringify(data));
}

function missingConfig(config, keys) {
  return keys.filter((key) => !config[key]);
}

function bearerToken(req) {
  const value = req.get("authorization") || "";
  const match = value.match(/^Bearer\s+(.+)$/i);

  console.log("Authorization format diagnostic:", {
  method: req.method,
  path: req.path,
  received: Boolean(value),
  bearerFormatMatched: Boolean(match),
  tokenPresent: Boolean(match && match[1].trim()),
});

  return match ? match[1].trim() : null;
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body);
  if (Buffer.isBuffer(req.body)) return JSON.parse(req.body.toString("utf8"));
  return {};
}

async function responseJsonOrNull(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Validate the Supabase access token and require an admin_profiles record.
 * The role is read using the service-role key, as in the original
 * timetable Cloudflare Function.
 */
async function authenticateRegisteredUser(req, config) {
  const accessToken = bearerToken(req);
  if (!accessToken) {
    return {
      success: false,
      status: 401,
      error: "ログイン情報がありません。",
    };
  }

  const userResponse = await fetch(
    `${config.SUPABASE_URL}/auth/v1/user`,
    {
      method: "GET",
      headers: {
        apikey: config.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (!userResponse.ok) {
  const errorBody = await userResponse.text();

  console.error("Supabase Auth diagnostic:", {
    status: userResponse.status,
    response: errorBody.slice(0, 500),
    supabaseHost: new URL(config.SUPABASE_URL).host,
    anonKeyPresent: Boolean(config.SUPABASE_ANON_KEY),
  });

  return {
    success: false,
    status: 401,
    error: "ログイン状態を確認できません。",
  };
}

  const user = await userResponse.json();
  if (!user?.id) {
    return {
      success: false,
      status: 401,
      error: "ユーザー情報を取得できませんでした。",
    };
  }

  const profileResponse = await fetch(
    `${config.SUPABASE_URL}/rest/v1/admin_profiles` +
      `?user_id=eq.${encodeURIComponent(user.id)}&select=user_id,role`,
    {
      method: "GET",
      headers: {
        apikey: config.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${config.SUPABASE_SERVICE_ROLE_KEY}`,
      },
    }
  );

  if (!profileResponse.ok) {
    console.error("admin_profiles authorization lookup failed:", profileResponse.status);
    return {
      success: false,
      status: 500,
      error: "権限情報を確認できませんでした。",
    };
  }

  const profiles = await profileResponse.json();
  if (!Array.isArray(profiles) || profiles.length === 0) {
    return {
      success: false,
      status: 403,
      error: "この情報を取得する権限がありません。",
    };
  }

  return {
    success: true,
    userId: user.id,
    role: profiles[0].role,
  };
}

/**
 * For admin-profile and notifications, retain the original behavior:
 * validate the token with Supabase Auth, then read the current user's
 * role using the user's access token and anon key.
 */
async function authenticateUserAndReadRole(req, config) {
  const accessToken = bearerToken(req);
  if (!accessToken) {
    return {
      success: false,
      status: 401,
      error: "ログイン情報がありません。",
    };
  }

  const userResponse = await fetch(
    `${config.SUPABASE_URL}/auth/v1/user`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        apikey: config.SUPABASE_ANON_KEY,
      },
    }
  );

  if (!userResponse.ok) {
    return {
      success: false,
      status: 401,
      error: "Supabase認証に失敗しました。",
    };
  }

  const user = await userResponse.json();
  if (!user?.id) {
    return {
      success: false,
      status: 401,
      error: "ユーザー情報を取得できませんでした。",
    };
  }

  const profileResponse = await fetch(
    `${config.SUPABASE_URL}/rest/v1/admin_profiles` +
      `?select=user_id,role&user_id=eq.${encodeURIComponent(user.id)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        apikey: config.SUPABASE_ANON_KEY,
      },
    }
  );

  if (!profileResponse.ok) {
    console.error("Current admin profile lookup failed:", profileResponse.status);
    return {
      success: false,
      status: 500,
      error: "管理者権限の確認に失敗しました。",
    };
  }

  const profiles = await profileResponse.json();
  return {
    success: true,
    user,
    role: Array.isArray(profiles) && profiles.length ? profiles[0].role : null,
  };
}

function sendAuthFailure(res, result) {
  return json(
    res,
    { success: false, error: result.error },
    result.status || 401
  );
}

// -----------------------------------------------------------------------------
// GET /api/timetable
// -----------------------------------------------------------------------------

exports.timetableApi = onRequest(
  { secrets: TIMETABLE_SECRETS },
  async (req, res) => {
    if (req.method !== "GET") {
      return json(res, { success: false, error: "Method Not Allowed" }, 405);
    }

    try {
      const config = getConfig();
      const missing = missingConfig(config, [
        "GAS_API_URL",
        "GAS_READ_SECRET",
      ]);
      if (missing.length) {
        console.error("Missing timetable configuration:", missing.join(", "));
        return json(res, { success: false, error: "サーバー設定エラー" }, 500);
      }

      const requestUrl = new URL(req.originalUrl, "https://firebase.local");
      const params = requestUrl.searchParams;
      const teacherId = params.get("teacher_id");
      const admin = params.get("admin");

      // Preserve the original registered-admin requirement for teacher_id.
      if (teacherId) {
        const auth = await authenticateRegisteredUser(req, config);
        if (!auth.success) return sendAuthFailure(res, auth);
      }

      // Registered admins may read class metadata.
      if (admin === "classMetadata") {
        const auth = await authenticateRegisteredUser(req, config);
        if (!auth.success) return sendAuthFailure(res, auth);
      }

      // quick/deep only: quick timetable, conflicts, and subjects.
      if (["quick", "conflicts", "subjects"].includes(admin)) {
        const auth = await authenticateRegisteredUser(req, config);
        if (!auth.success) return sendAuthFailure(res, auth);

        if (auth.role !== "quick" && auth.role !== "deep") {
          return json(
            res,
            { success: false, error: "この情報を取得する権限がありません。" },
            403
          );
        }
      }

      // Student timetable requests without admin/teacher parameters remain public,
      // matching the existing client request (no Authorization header).
      const gasResponse = await fetch(config.GAS_API_URL, {
        method: "POST",
        redirect: "follow",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "readTimetable",
          params: Object.fromEntries(params.entries()),
          secret: config.GAS_READ_SECRET,
        }),
      });

      if (gasResponse.redirected || !gasResponse.ok) {
        let finalUrl = null;
        try {
          const parsed = new URL(gasResponse.url);
          finalUrl = `${parsed.origin}${parsed.pathname}`;
        } catch {
          finalUrl = "unavailable";
        }
        console.warn("GAS read request diagnostic:", {
          status: gasResponse.status,
          redirected: gasResponse.redirected,
          finalUrl,
          contentType: gasResponse.headers.get("content-type"),
        });
      }

      const gasText = await gasResponse.text();
      let gasData;
      try {
        gasData = JSON.parse(gasText);
      } catch {
        console.error("GAS read response was not valid JSON:", {
          status: gasResponse.status,
          contentType: gasResponse.headers.get("content-type"),
          redirected: gasResponse.redirected,
        });
        return json(
          res,
          { success: false, error: "時間割データを取得できませんでした。" },
          502
        );
      }

      if (!gasResponse.ok) {
        console.error("GAS read request failed:", gasResponse.status);
        return json(
          res,
          { success: false, error: "時間割データを取得できませんでした。" },
          502
        );
      }

      return json(res, gasData, 200);
    } catch (error) {
      console.error("timetable GET failed:", error?.message || "unknown error");
      return json(
        res,
        { success: false, error: "サーバー内部でエラーが発生しました。" },
        500
      );
    }
  }
);

// -----------------------------------------------------------------------------
// POST /api/timetable-change
// -----------------------------------------------------------------------------

exports.timetableChangeApi = onRequest(
  { secrets: CHANGE_SECRETS },
  async (req, res) => {
    if (req.method !== "POST") {
      return json(res, { success: false, error: "Method Not Allowed" }, 405);
    }

    try {
      const config = getConfig();
      const missing = missingConfig(config, [
        "GAS_API_URL",
        "GAS_WRITE_SECRET",
      ]);
      if (missing.length) {
        console.error("Missing timetable-change configuration:", missing.join(", "));
        return json(res, { success: false, error: "サーバー設定エラー" }, 500);
      }

      const accessToken = bearerToken(req);
      if (!accessToken) {
        return json(res, { success: false, error: "ログイン情報がありません。" }, 401);
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return json(res, { success: false, error: "リクエスト形式が正しくありません。" }, 400);
      }

      const userResponse = await fetch(
        `${config.SUPABASE_URL}/auth/v1/user`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            apikey: config.SUPABASE_ANON_KEY,
          },
        }
      );

      if (!userResponse.ok) {
        return json(res, { success: false, error: "Supabase認証に失敗しました。" }, 401);
      }

      const user = await userResponse.json();
      if (!user?.id) {
        return json(res, { success: false, error: "ユーザー情報を取得できませんでした。" }, 401);
      }

      const profileResponse = await fetch(
        `${config.SUPABASE_URL}/rest/v1/admin_profiles` +
          `?select=user_id,role&user_id=eq.${encodeURIComponent(user.id)}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            apikey: config.SUPABASE_ANON_KEY,
          },
        }
      );

      if (!profileResponse.ok) {
        return json(res, { success: false, error: "管理者情報の確認に失敗しました。" }, 500);
      }

      const profiles = await profileResponse.json();
      const role = Array.isArray(profiles) && profiles.length ? profiles[0].role : null;
      const action = body.action;

      const quickActions = ["updateTimetableChange"];
      const deepActions = ["updateTimetableBase"];

      if (!quickActions.includes(action) && !deepActions.includes(action)) {
        return json(res, { success: false, error: "許可されていない操作です。" }, 403);
      }

      if (quickActions.includes(action) && role !== "quick" && role !== "deep") {
        return json(res, { success: false, error: "時間割変更の権限がありません。" }, 403);
      }

      if (deepActions.includes(action) && role !== "deep") {
        return json(res, { success: false, error: "深い管理操作を行う権限がありません。" }, 403);
      }

      const gasResponse = await fetch(config.GAS_API_URL, {
        method: "POST",
        redirect: "follow",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...body,
          secret: config.GAS_WRITE_SECRET,
        }),
      });

      const gasText = await gasResponse.text();
      let gasData;
      try {
        gasData = JSON.parse(gasText);
      } catch {
        console.error("GAS write response was not valid JSON");
        return json(
          res,
          { success: false, error: "時間割変更の処理に失敗しました。" },
          502
        );
      }

      return json(res, gasData, gasResponse.ok ? 200 : 500);
    } catch (error) {
      console.error("timetable-change POST failed:", error?.message || "unknown error");
      return json(
        res,
        { success: false, error: "サーバー内部でエラーが発生しました。" },
        500
      );
    }
  }
);

// -----------------------------------------------------------------------------
// /api/admin-profile (GET, POST, DELETE)
// -----------------------------------------------------------------------------

exports.adminProfileApi = onRequest(
  { secrets: ALL_SECRETS },
  async (req, res) => {
    if (!["GET", "POST", "DELETE"].includes(req.method)) {
      return json(res, { success: false, error: "Method Not Allowed" }, 405);
    }

    try {
      const config = getConfig();
      const missing = missingConfig(config, [
        "SUPABASE_URL",
        "SUPABASE_ANON_KEY",
        "SUPABASE_SERVICE_ROLE_KEY",
      ]);
      if (missing.length) {
        console.error("Missing admin-profile configuration:", missing.join(", "));
        return json(res, { success: false, error: "サーバー設定エラー" }, 500);
      }

      const auth = await authenticateUserAndReadRole(req, config);
      if (!auth.success) return sendAuthFailure(res, auth);

      // All three original operations require deep.
      if (auth.role !== "deep") {
        const message = req.method === "GET"
          ? "管理者一覧を取得する権限がありません。"
          : req.method === "POST"
            ? "管理者を追加する権限がありません。"
            : "管理者を削除する権限がありません。";
        return json(res, { success: false, error: message }, 403);
      }

      const serviceHeaders = {
        apikey: config.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${config.SUPABASE_SERVICE_ROLE_KEY}`,
      };

      if (req.method === "GET") {
        const adminProfilesResponse = await fetch(
          `${config.SUPABASE_URL}/rest/v1/admin_profiles?select=user_id,display_name,role`,
          { method: "GET", headers: serviceHeaders }
        );

        if (!adminProfilesResponse.ok) {
          return json(res, { success: false, error: "管理者プロフィールの取得に失敗しました。" }, 500);
        }

        const adminProfiles = await adminProfilesResponse.json();

        const authUsersResponse = await fetch(
          `${config.SUPABASE_URL}/auth/v1/admin/users?page=1&per_page=1000`,
          { method: "GET", headers: serviceHeaders }
        );

        if (!authUsersResponse.ok) {
          console.error("Supabase Auth users fetch failed:", authUsersResponse.status);
          return json(res, { success: false, error: "認証ユーザー一覧の取得に失敗しました。" }, 500);
        }

        const authUsersData = await authUsersResponse.json();
        const authUsers = Array.isArray(authUsersData)
          ? authUsersData
          : (authUsersData.users || []);

        const profileMap = new Map(
          adminProfiles.map((profile) => [String(profile.user_id), profile])
        );

        const users = authUsers.map((user) => {
          const userId = String(user.id || "");
          const profile = profileMap.get(userId);

          if (profile) {
            return {
              user_id: userId,
              display_name:
                profile.display_name ||
                user.user_metadata?.display_name ||
                "表示名未設定",
              role: profile.role || "",
            };
          }

          return {
            user_id: userId,
            display_name:
              user.user_metadata?.display_name ||
              user.user_metadata?.full_name ||
              user.user_metadata?.name ||
              "表示名未設定",
            role: null,
          };
        });

        return json(res, { success: true, data: users });
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return json(res, { success: false, error: "リクエスト形式が正しくありません。" }, 400);
      }

      if (req.method === "POST") {
        const userId = String(body.user_id || "").trim();
        const displayName = String(body.display_name || "").trim();
        const role = String(body.role || "").trim();

        if (!userId) {
          return json(res, { success: false, error: "User IDを入力してください。" }, 400);
        }
        if (!displayName) {
          return json(res, { success: false, error: "表示名を入力してください。" }, 400);
        }
        if (!["user", "quick", "deep"].includes(role)) {
          return json(res, { success: false, error: "roleはuser、quick、deepのいずれかを指定してください。" }, 400);
        }

        const insertResponse = await fetch(
          `${config.SUPABASE_URL}/rest/v1/admin_profiles`,
          {
            method: "POST",
            headers: {
              ...serviceHeaders,
              "Content-Type": "application/json",
              Prefer: "return=representation",
            },
            body: JSON.stringify({
              user_id: userId,
              display_name: displayName,
              role,
            }),
          }
        );

        const insertData = await responseJsonOrNull(insertResponse);
        if (!insertResponse.ok) {
          console.error("admin_profiles insert failed:", insertResponse.status);
          return json(res, { success: false, error: "管理者プロフィールの登録に失敗しました。" }, insertResponse.status);
        }

        return json(res, { success: true, data: insertData });
      }

      // DELETE: preserve the original account deletion behavior.
      const targetUserId = String(body.user_id || "").trim();
      if (!targetUserId) {
        return json(res, { success: false, error: "削除対象のUser IDがありません。" }, 400);
      }

      if (targetUserId === auth.user.id) {
        return json(res, { success: false, error: "自分自身のアカウントは削除できません。" }, 400);
      }

      // Protect the last deep administrator.
      const deepAdminsResponse = await fetch(
        `${config.SUPABASE_URL}/rest/v1/admin_profiles?select=user_id&role=eq.deep`,
        {
          method: "GET",
          headers: serviceHeaders,
        }
      );

      if (!deepAdminsResponse.ok) {
        console.error("Could not verify remaining deep administrators:", deepAdminsResponse.status);
        return json(res, { success: false, error: "管理者の安全確認に失敗したため、削除を中止しました。" }, 500);
      }

      const deepAdmins = await deepAdminsResponse.json();
      if (!Array.isArray(deepAdmins)) {
        return json(res, { success: false, error: "管理者の安全確認に失敗したため、削除を中止しました。" }, 500);
      }

      const targetIsDeepAdmin = deepAdmins.some(
        (admin) => admin.user_id === targetUserId
      );

      if (targetIsDeepAdmin && deepAdmins.length <= 1) {
        return json(res, { success: false, error: "最後のdeep管理者は削除できません。" }, 400);
      }

      // First remove admin_profiles, as in the original implementation.
      const deleteProfileResponse = await fetch(
        `${config.SUPABASE_URL}/rest/v1/admin_profiles?user_id=eq.${encodeURIComponent(targetUserId)}`,
        {
          method: "DELETE",
          headers: {
            ...serviceHeaders,
            Prefer: "return=representation",
          },
        }
      );

      const deleteProfileData = await responseJsonOrNull(deleteProfileResponse);
      if (!deleteProfileResponse.ok) {
        console.error("admin_profiles delete failed:", deleteProfileResponse.status);
        return json(res, { success: false, error: "管理者プロフィールの削除に失敗しました。" }, deleteProfileResponse.status);
      }

      // Then delete the Supabase Auth user account as before.
      const deleteAuthResponse = await fetch(
        `${config.SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(targetUserId)}`,
        {
          method: "DELETE",
          headers: serviceHeaders,
        }
      );

      await deleteAuthResponse.text();
      if (!deleteAuthResponse.ok) {
        console.error("Supabase Auth user delete failed:", deleteAuthResponse.status);
        return json(res, { success: false, error: "認証アカウントを削除できませんでした。" }, deleteAuthResponse.status);
      }

      return json(res, {
        success: true,
        data: {
          user_id: targetUserId,
          admin_profile_deleted:
            Array.isArray(deleteProfileData) && deleteProfileData.length > 0,
          authentication_deleted: true,
        },
      });
    } catch (error) {
      console.error("admin-profile request failed:", error?.message || "unknown error");
      return json(
        res,
        { success: false, error: "サーバー内部でエラーが発生しました。" },
        500
      );
    }
  }
);

// -----------------------------------------------------------------------------
// POST /api/notifications
// -----------------------------------------------------------------------------

exports.notificationsApi = onRequest(
  { secrets: SUPABASE_SECRETS },
  async (req, res) => {
    if (req.method !== "POST") {
      return json(res, { success: false, error: "Method Not Allowed" }, 405);
    }

    try {
      const config = getConfig();
      const missing = missingConfig(config, [
        "SUPABASE_URL",
        "SUPABASE_ANON_KEY",
        "SUPABASE_SERVICE_ROLE_KEY",
      ]);
      if (missing.length) {
        console.error("Missing notifications configuration:", missing.join(", "));
        return json(res, { success: false, error: "サーバー設定エラー" }, 500);
      }

      const auth = await authenticateUserAndReadRole(req, config);
      if (!auth.success) return sendAuthFailure(res, auth);

      if (auth.role !== "quick" && auth.role !== "deep") {
        return json(
          res,
          { success: false, error: "お知らせを管理する権限がありません。" },
          403
        );
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return json(res, { success: false, error: "リクエスト形式が正しくありません。" }, 400);
      }

      const serviceHeaders = {
        apikey: config.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${config.SUPABASE_SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
      };

      const targets = {
        grades: new Set(["all", "1", "2", "3"]),
        classes: new Set(["all", "1", "2", "3", "4", "5", "6", "7"]),
        courses: new Set([
          "all",
          "none",
          "humanities",
          "science",
          "explore-humanities",
          "explore-science",
        ]),
      };

      function isValidTargetArray(values, allowed) {
        return (
          Array.isArray(values) &&
          values.length >= 1 &&
          values.length <= allowed.size &&
          values.every((value) => typeof value === "string" && allowed.has(value)) &&
          new Set(values).size === values.length
        );
      }

      if (body.action === "insert") {
        const notification = body.notification;

        if (
          !notification ||
          typeof notification.id !== "string" ||
          !notification.id.trim() ||
          typeof notification.title !== "string" ||
          typeof notification.body !== "string" ||
          typeof notification.display_start !== "string" ||
          !Number.isFinite(Date.parse(notification.display_start)) ||
          typeof notification.display_end !== "string" ||
          !Number.isFinite(Date.parse(notification.display_end)) ||
          !notification.targets ||
          !isValidTargetArray(notification.targets.grades, targets.grades) ||
          !isValidTargetArray(notification.targets.classes, targets.classes) ||
          !isValidTargetArray(notification.targets.courses, targets.courses) ||
          (notification.kind !== undefined && typeof notification.kind !== "string")
        ) {
          return json(res, { success: false, error: "お知らせの内容が正しくありません。" }, 400);
        }

        const insertResponse = await fetch(
          `${config.SUPABASE_URL}/rest/v1/notifications?select=*`,
          {
            method: "POST",
            headers: {
              ...serviceHeaders,
              Prefer: "return=representation",
            },
            body: JSON.stringify([notification]),
          }
        );

        const resultText = await insertResponse.text();
        if (!insertResponse.ok) {
          console.error("notifications insert failed:", insertResponse.status);
          return json(res, { success: false, error: "お知らせを保存できませんでした。" }, 500);
        }

        const rows = resultText ? JSON.parse(resultText) : [];
        return json(res, {
          success: true,
          data: rows[0] || notification,
        });
      }

      if (body.action === "delete") {
        if (typeof body.id !== "string" || !body.id.trim()) {
          return json(res, { success: false, error: "削除対象が指定されていません。" }, 400);
        }

        const deleteResponse = await fetch(
          `${config.SUPABASE_URL}/rest/v1/notifications?id=eq.${encodeURIComponent(body.id)}`,
          {
            method: "DELETE",
            headers: {
              ...serviceHeaders,
              Prefer: "return=minimal",
            },
          }
        );

        if (!deleteResponse.ok) {
          console.error("notifications delete failed:", deleteResponse.status);
          return json(res, { success: false, error: "お知らせを削除できませんでした。" }, 500);
        }

        return json(res, { success: true });
      }

      return json(res, { success: false, error: "許可されていない操作です。" }, 400);
    } catch (error) {
      console.error("notifications API failed:", error?.message || "unknown error");
      return json(
        res,
        { success: false, error: "サーバー内部でエラーが発生しました。" },
        500
      );
    }
  }
);
