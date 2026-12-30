/* Atoms Cloud runtime SDK. Injected automatically into preview/published HTML. */
(function () {
  "use strict";

  var project = window.__ATOMS_PROJECT__ || null;
  if (!project || !project.id) {
    window.Atoms = null;
    return;
  }

  // Explicit API base injected by the platform (e.g. "/builder/runtime/preview/<pid>/api"
  // or "/builder/runtime/p/<slug>/api"); otherwise keep the local / runtime default.
  var EXPLICIT_API = window.__ATOMS_RUNTIME_API__ ? String(window.__ATOMS_RUNTIME_API__).replace(/\/+$/, "") : "";
  var BASE = EXPLICIT_API || "/runtime/" + encodeURIComponent(project.id) + "/api";
  var RUNTIME_OVERRIDE = EXPLICIT_API ? "" : (window.__ATOMS_RUNTIME_BASE__ || "");
  var TOKEN_KEY = "atoms_cloud_token_" + project.id;
  var memoryToken = null;

  function runtimeUrl(path) {
    // Vercel deployments use "/api/atoms?p=" and pass the runtime path as a query.
    if (!RUNTIME_OVERRIDE) return BASE + path;
    var raw = String(path || "");
    var split = raw.split("?");
    var url = RUNTIME_OVERRIDE + encodeURIComponent(split[0]);
    if (split.length > 1 && split[1]) url += "&" + split.slice(1).join("?");
    return url;
  }

  function getToken() {
    try {
      var stored = window.localStorage.getItem(TOKEN_KEY);
      if (stored) return stored;
    } catch (error) { /* storage may be disabled */ }
    return memoryToken;
  }

  function setToken(token) {
    memoryToken = token || null;
    try {
      if (token) window.localStorage.setItem(TOKEN_KEY, token);
      else window.localStorage.removeItem(TOKEN_KEY);
    } catch (error) { /* ignore */ }
  }

  async function request(path, options) {
    options = options || {};
    var method = options.method || "GET";
    var headers = { Accept: "application/json" };
    var authRequired = options.auth !== false;
    var token = getToken();
    if (authRequired && token) headers.Authorization = "Bearer " + token;
    var init = { method: method, headers: headers };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
    var response;
    try {
      response = await fetch(runtimeUrl(path), init);
    } catch (error) {
      var networkError = new Error("无法连接到 Atoms Cloud 运行时");
      networkError.code = "network";
      throw networkError;
    }
    var data = null;
    var text = await response.text();
    if (text) {
      try { data = JSON.parse(text); } catch (error) { data = null; }
    }
    if (!response.ok) {
      var info = (data && data.error) || {};
      var err = new Error(info.message || "请求失败（HTTP " + response.status + "）");
      err.status = response.status;
      err.code = info.code || "http_error";
      if (response.status === 401) setToken(null);
      throw err;
    }
    return data || {};
  }

  function query(params) {
    if (!params) return "";
    var search = new URLSearchParams();
    Object.keys(params).forEach(function (key) {
      var value = params[key];
      if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
    });
    var text = search.toString();
    return text ? "?" + text : "";
  }

  function collectionPath(collection, id) {
    var base = "/collections/" + encodeURIComponent(collection);
    return id === undefined ? base : base + "/" + encodeURIComponent(id);
  }

  function objectPath(key) {
    return "/storage/" + key.split("/").map(function (s) { return encodeURIComponent(s); }).join("/");
  }

  // Browser btoa is not Unicode-safe; convert bytes via a FileReader-free path.
  function toBase64(str) {
    var bytes = new TextEncoder().encode(str);
    var binary = "";
    bytes.forEach(function (b) { binary += String.fromCharCode(b); });
    return btoa(binary);
  }

  window.Atoms = {
    project: project,
    tokenKey: TOKEN_KEY,
    auth: {
      register: async function (payload) {
        var res = await request("/auth/register", { method: "POST", body: payload || {}, auth: false });
        if (res.token) setToken(res.token);
        return res;
      },
      login: async function (payload) {
        var res = await request("/auth/login", { method: "POST", body: payload || {}, auth: false });
        if (res.token) setToken(res.token);
        return res;
      },
      logout: async function () {
        try { await request("/auth/logout", { method: "POST" }); } finally { setToken(null); }
        return { ok: true };
      },
      me: function () {
        // Avoid a noisy 401 network error in the console when nobody is logged in yet.
        if (!getToken()) return Promise.resolve({ user: null });
        return request("/auth/me");
      }
    },
    apiKeys: {
      list: function () { return request("/auth/api-keys"); },
      create: function (payload) { return request("/auth/api-keys", { method: "POST", body: payload || {} }); },
      remove: function (id) { return request("/auth/api-keys/" + encodeURIComponent(id), { method: "DELETE" }); }
    },
    db: {
      list: function (collection, params) {
        return request(collectionPath(collection) + query(params));
      },
      create: function (collection, data) {
        return request(collectionPath(collection), { method: "POST", body: data || {} });
      },
      update: function (collection, id, data) {
        return request(collectionPath(collection, id), { method: "PATCH", body: data || {} });
      },
      remove: function (collection, id) {
        return request(collectionPath(collection, id), { method: "DELETE" });
      }
    },
    storage: {
      // Upload text/binary as base64 (small files; local substitute for object storage).
      upload: function (key, data, options) {
        options = options || {};
        var body = {
          key: key,
          mime: options.mime || "application/octet-stream",
          data_base64: typeof data === "string" ? toBase64(data) : data
        };
        return request("/storage", { method: "POST", body: body });
      },
      list: function (params) { return request("/storage" + query(params)); },
      remove: function (key) { return request(objectPath(key), { method: "DELETE" }); },
      url: function (key) { return runtimeUrl(objectPath(key)); }
    },
    payments: {
      orders: {
        list: function () { return request("/payments/orders"); },
        create: function (payload) { return request("/payments/orders", { method: "POST", body: payload || {} }); },
        get: function (id) { return request("/payments/orders/" + encodeURIComponent(id)); }
      },
      subscriptions: {
        list: function () { return request("/payments/subscriptions"); },
        create: function (payload) { return request("/payments/subscriptions", { method: "POST", body: payload || {} }); },
        cancel: function (id) { return request("/payments/subscriptions/" + encodeURIComponent(id) + "/cancel", { method: "POST" }); }
      }
    },
    track: function (name, props) {
      return request("/events", { method: "POST", body: { name: name, props: props || {} }, auth: false }).catch(function () { return { ok: false }; });
    }
  };
})();
