import { API_BASE_URL, APP_BASE_URL } from "./config.js";

export class KenomicApi {
  constructor() {
    this.cookies = new Map();
  }

  _updateCookies(res) {
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : [];
    for (const raw of setCookies) {
      const pair = raw.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq === -1) continue;
      const k = pair.slice(0, eq).trim();
      const v = pair.slice(eq + 1).trim();
      if (v) this.cookies.set(k, v);
      else this.cookies.delete(k);
    }
  }

  _cookieHeader() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  async request(method, path, { data, params, headers = {} } = {}) {
    let url = `${API_BASE_URL}${path}`;
    if (params) {
      const qs = new URLSearchParams(
        Object.entries(params).filter(([, v]) => v !== undefined && v !== null)
      ).toString();
      if (qs) url += `?${qs}`;
    }

    const reqHeaders = {
      Accept: "application/json, text/plain, */*",
      Origin: APP_BASE_URL,
      Referer: `${APP_BASE_URL}/`,
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      ...headers,
    };

    const cookieStr = this._cookieHeader();
    if (cookieStr) reqHeaders.Cookie = cookieStr;

    const csrf = this.cookies.get("csrftoken");
    if (csrf && method !== "GET" && method !== "HEAD") {
      reqHeaders["X-CSRFToken"] = csrf;
    }

    let body;
    if (data !== undefined) {
      reqHeaders["Content-Type"] = "application/json";
      body = JSON.stringify(data);
    }

    const res = await fetch(url, { method, headers: reqHeaders, body });
    this._updateCookies(res);

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }

    if (!res.ok) {
      const err = new Error(
        `HTTP ${res.status} ${method} ${path}: ${
          typeof json === "string" ? json.slice(0, 200) : JSON.stringify(json)
        }`
      );
      err.status = res.status;
      err.data = json;
      throw err;
    }
    return json;
  }

  get(path, opts) {
    return this.request("GET", path, opts);
  }
  post(path, data, opts = {}) {
    return this.request("POST", path, { ...opts, data });
  }
  patch(path, data, opts = {}) {
    return this.request("PATCH", path, { ...opts, data });
  }

  async loginWithWallet(account, chainId) {
    const nonceRes = await this.post("/auth/wallet/nonce/", {
      address: account.address,
      chain_id: chainId,
    });
    const signature = await account.signMessage({
      message: nonceRes.message,
    });
    const verifyRes = await this.post("/auth/wallet/verify/", {
      message: nonceRes.message,
      signature,
    });
    return verifyRes;
  }

  async getMe() {
    return this.get("/auth/user/me/");
  }

  async applyReferral(code) {
    if (!code) return null;
    return this.post("/campaign/referral/", {
      code,
      captured_at: new Date().toISOString(),
    });
  }

  async getCampaignConfig() {
    return this.get("/campaign/config/");
  }

  async getCampaignMe() {
    return this.get("/campaign/me/");
  }

  async getCampaignEntries(offset = 0, limit = 50) {
    return this.get("/campaign/me/entries/", { params: { offset, limit } });
  }

  async createAndOpenShareLink() {
    const res = await this.post("/campaign/share-links/", {
      kind: "generic",
      platform: "x",
    });
    const shareUrl = res?.url || res?.link || res?.short_url;
    if (shareUrl) {
      // Simulate someone opening the tracked link (distinct User-Agent, no session cookie)
      await fetch(shareUrl, {
        method: "GET",
        redirect: "follow",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        },
      }).catch(() => {});
    }
    return res;
  }

  async listTokens() {
    return this.get("/kenomic/agent/tokens/");
  }

  async getToken(tokenId) {
    return this.get(`/kenomic/agent/tokens/${tokenId}/`);
  }

  async createQuickLaunchToken({
    name,
    symbol,
    template = "meme",
    maxSupply = "1000000000",
    price = "0.0001",
    logo = "",
  }) {
    if (template === "meme") {
      return this.post("/kenomic/agent/tokens/", {
        name,
        symbol,
        logo,
        mode: "keni",
        quick_meme: {
          max_supply: maxSupply,
          price,
        },
      });
    }
    return this.post("/kenomic/agent/tokens/", {
      name,
      symbol,
      logo,
      mode: "keni",
      quick_launch: {
        template,
        max_supply: maxSupply,
        price,
      },
    });
  }

  async updateTokenSection(tokenId, section, values, expectedUpdatedAt) {
    return this.patch(`/kenomic/agent/tokens/${tokenId}/`, {
      section,
      values,
      ...(expectedUpdatedAt ? { expected_updated_at: expectedUpdatedAt } : {}),
    });
  }

  async patchLaunchOps(tokenId, launchOps, updatedAt) {
    return this.patch(
      `/kenomic/agent/tokens/${tokenId}/`,
      { launch_ops: launchOps },
      updatedAt ? { headers: { "If-Match": updatedAt } } : {}
    );
  }

  async createConversation(title) {
    return this.post("/kenomic/agent/conversations/", { title: title || null });
  }

  async attachTokenToConversation(conversationId, tokenId) {
    return this.post(`/kenomic/agent/conversations/${conversationId}/tokens/`, {
      token_id: tokenId,
    });
  }

  async sendChatMessage(conversationId, message) {
    return this.post("/kenomic/agent/task/", {
      message,
      conversation_id: Number(conversationId),
      web_search_enabled: false,
      prompt_mode: "analysis",
      prompt_context: {},
    });
  }

  async getLaunchReadiness(tokenId) {
    return this.get(`/kenomic/agent/tokens/${tokenId}/launch-readiness/`);
  }

  async getLaunchOperation(tokenId) {
    return this.get(`/kenomic/agent/tokens/${tokenId}/launch-operation/`);
  }

  async postLaunchOperation(tokenId, payload) {
    return this.post(`/kenomic/agent/tokens/${tokenId}/launch-operation/`, payload);
  }

  async listTokenSimulations(tokenId) {
    return this.get("/kenomic/simulations/", { params: { token: tokenId } });
  }

  async createSimulation(payload) {
    return this.post("/kenomic/simulations/", payload);
  }

  async getSimulation(simId) {
    return this.get(`/kenomic/simulations/${simId}/`);
  }
}
