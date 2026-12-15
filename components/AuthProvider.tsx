"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { MissingRefreshTokenError, refreshStoredTokens, requestWithRefresh, type Tokens } from "@/lib/authRefresh";

const API = process.env.NEXT_PUBLIC_API_BASE ?? "/api";
const ACCESS = "esstorah.accessToken";
const REFRESH = "esstorah.refreshToken";
const USER_NAME = "esstorah.userName";
const VERIFIER = "esstorah.pkceVerifier";
const RETURN_PATH = "esstorah.returnPath";
const AUTH_POPUP = "esstorah.authPopup";

export type Bookmark = {
  id: number;
  parasha: string;
  ref: string;
  kind: "question" | "answer";
  text: string;
  created_at: string;
};
export type BookmarkInput = Pick<Bookmark, "parasha" | "ref" | "kind" | "text">;

type AuthContextValue = {
  ready: boolean;
  authenticated: boolean;
  isAdmin: boolean;
  name: string;
  error: string;
  needsLogin: boolean;
  bookmarks: Bookmark[];
  login: () => Promise<void>;
  logout: () => void;
  toggleBookmark: (item: BookmarkInput) => Promise<void>;
  request: (path: string, options?: RequestInit) => Promise<Response>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function decode(token: string): { exp?: number; sub?: string; name?: string; preferred_username?: string; email?: string; nickname?: string } {
  const payload = token.split(".")[1];
  if (!payload) throw new Error("Érvénytelen azonosító token.");
  const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))));
}

function displayName(token: string): string | undefined {
  const claims = decode(token);
  return claims.name || claims.preferred_username || claims.email || claims.nickname;
}

function base64url(bytes: Uint8Array) {
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

let initialization: Promise<Tokens | null> | null = null;
let refreshInFlight: Promise<string> | null = null;

class AuthError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

function isTerminalRefreshError(error: unknown): boolean {
  return error instanceof MissingRefreshTokenError || (error instanceof AuthError && error.code === "invalid_grant");
}

async function postForm(path: string, values: Record<string, string>): Promise<Tokens> {
  const response = await fetch(`${API}/auth/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(values),
  });
  if (!response.ok) {
    const detail: { error?: unknown } = await response.json().catch(() => ({}));
    const code = typeof detail.error === "string" ? detail.error : undefined;
    if (path === "refresh" && code === "invalid_grant") {
      throw new AuthError("A munkamenet nem frissíthető; jelentkezz be újra.", code);
    }
    throw new AuthError(`A bejelentkezés nem sikerült (${response.status}${code ? `: ${code}` : ""}).`, code);
  }
  const tokens: Tokens = await response.json();
  if (!tokens.access_token) throw new Error("Az azonosító szolgáltatás nem küldött hozzáférési tokent.");
  return tokens;
}

async function initialize(): Promise<Tokens | null> {
  const params = new URLSearchParams(window.location.search);
  const error = params.get("error");
  const code = params.get("code");
  if ((error || code) && sessionStorage.getItem(AUTH_POPUP) === "true") {
    window.history.replaceState(window.history.state, "", window.location.pathname);
    sessionStorage.removeItem(AUTH_POPUP);
    if (!window.opener) throw new Error("A bejelentkezési ablak kapcsolata megszakadt. Próbáld újra.");
    window.opener.postMessage({
      type: "esstorah-auth-result", code, state: params.get("state"), error,
    }, location.origin);
    window.close();
    return null;
  }
  if (error) {
    window.history.replaceState(window.history.state, "", window.location.pathname);
    throw new Error(`A bejelentkezés nem sikerült: ${error}`);
  }
  if (code) {
    window.history.replaceState(window.history.state, "", window.location.pathname);
    const verifier = sessionStorage.getItem(VERIFIER);
    if (!verifier || params.get("state") !== verifier) throw new Error("Érvénytelen bejelentkezési állapot.");
    const tokens = await postForm("token", { code, code_verifier: verifier, redirect_uri: `${location.origin}/` });
    sessionStorage.removeItem(VERIFIER);
    const path = sessionStorage.getItem(RETURN_PATH);
    sessionStorage.removeItem(RETURN_PATH);
    const userName = (tokens.id_token && displayName(tokens.id_token)) || displayName(tokens.access_token);
    if (userName) localStorage.setItem(USER_NAME, userName);
    else localStorage.removeItem(USER_NAME);
    if (tokens.refresh_token) localStorage.setItem(REFRESH, tokens.refresh_token);
    else localStorage.removeItem(REFRESH);
    localStorage.setItem(ACCESS, tokens.access_token);
    location.replace(path?.startsWith("/") && !path.startsWith("//") ? path : "/");
    return null;
  }
  const access = localStorage.getItem(ACCESS);
  return access ? { access_token: access, refresh_token: localStorage.getItem(REFRESH) ?? undefined } : null;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [tokenRevision, setTokenRevision] = useState(0);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [needsLogin, setNeedsLogin] = useState(false);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const authPopup = useRef<{ window: Window; verifier: string } | null>(null);
  const loginPending = useRef(false);
  const access = useRef("");
  const refresh = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generation = useRef(0);
  const adminRecovery = useRef({ attempted: false });

  const logout = useCallback(() => {
    generation.current++;
    adminRecovery.current.attempted = false;
    access.current = "";
    refresh.current = "";
    if (timer.current) clearTimeout(timer.current);
    localStorage.removeItem(ACCESS);
    localStorage.removeItem(REFRESH);
    localStorage.removeItem(USER_NAME);
    setAuthenticated(false);
    setIsAdmin(false);
    setName("");
    setBookmarks([]);
    setNeedsLogin(false);
  }, []);

  const applyTokens = useCallback((tokens: Tokens) => {
    const claims = decode(tokens.access_token);
    if (!claims.exp) throw new Error("A hozzáférési tokennek nincs lejárata.");
    access.current = tokens.access_token;
    refresh.current = tokens.refresh_token ?? refresh.current;
    const userName = (tokens.id_token && displayName(tokens.id_token)) ||
      displayName(tokens.access_token) || localStorage.getItem(USER_NAME);
    if (userName) localStorage.setItem(USER_NAME, userName);
    if (refresh.current) localStorage.setItem(REFRESH, refresh.current);
    localStorage.setItem(ACCESS, access.current);
    setName(userName || "felhasználó");
    setAuthenticated(true);
    setNeedsLogin(false);
    setTokenRevision((revision) => revision + 1);
    return claims.exp;
  }, []);

  const refreshTokens = useCallback(async () => {
    const currentGeneration = generation.current;
    if (!refreshInFlight) {
      refreshInFlight = refreshStoredTokens({
        storage: localStorage,
        locks: navigator.locks,
        accessKey: ACCESS,
        refreshKey: REFRESH,
        accessToken: access.current,
        isCurrent: () => generation.current === currentGeneration,
        isUsable: (token) => (decode(token).exp ?? 0) * 1000 > Date.now() + 60000,
        exchange: (token) => postForm("refresh", { refresh_token: token }),
        apply: (tokens) => {
          refresh.current = localStorage.getItem(REFRESH) ?? "";
          applyTokens(tokens);
        },
      }).finally(() => { refreshInFlight = null; });
    }
    return refreshInFlight;
  }, [applyTokens]);

  const request = useCallback(async (path: string, options: RequestInit = {}) => {
    if (!access.current) throw new Error("Jelentkezz be.");
    const requestGeneration = generation.current;
    const send = (token: string) => fetch(`${API}${path}`, {
      ...options,
      headers: { ...options.headers, Authorization: `Bearer ${token}` },
    });
    let response: Response;
    try {
      response = await requestWithRefresh(send, access.current, refreshTokens,
        path === "/auth/me" ? adminRecovery.current : undefined);
    } catch (err) {
      if (generation.current === requestGeneration && isTerminalRefreshError(err)) setNeedsLogin(true);
      throw err;
    }
    if (generation.current !== requestGeneration) throw new Error("A munkamenet megszűnt.");
    if (response.status === 401) {
      if (path === "/auth/me") {
        setNeedsLogin(true);
        throw new Error("Az adminjog ellenőrzése nem sikerült. Jelentkezz be újra.");
      }
      throw new Error("A kérés hitelesítése nem sikerült (401).");
    }
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      throw new Error(typeof detail?.detail === "string" ? detail.detail : `A kérés sikertelen (${response.status}).`);
    }
    return response;
  }, [refreshTokens]);

  useEffect(() => {
    if (!ready || !authenticated || !access.current ||
        (decode(access.current).exp ?? 0) * 1000 <= Date.now()) return;
    let active = true;
    request("/auth/me")
      .then((response) => response.json())
      .then((data: { isAdmin: boolean }) => { if (active) setIsAdmin(data.isAdmin === true); })
      .catch((err: Error) => { if (active) { setIsAdmin(false); setError(err.message); } });
    return () => { active = false; };
  }, [ready, authenticated, request, tokenRevision]);

  const loadBookmarks = useCallback(async () => {
    const currentGeneration = generation.current;
    const response = await request("/bookmarks");
    const data: { bookmarks: Bookmark[] } = await response.json();
    if (generation.current === currentGeneration) setBookmarks(data.bookmarks);
  }, [request]);

  useEffect(() => {
    if (!initialization) initialization = initialize().finally(() => { initialization = null; });
    initialization.then(async (tokens) => {
      if (tokens) {
        refresh.current = tokens.refresh_token ?? "";
        const exp = applyTokens(tokens);
        if (exp * 1000 - Date.now() < 60000) await refreshTokens();
        await loadBookmarks();
      }
    }).catch((err: Error) => {
      setError(err.message);
      if (isTerminalRefreshError(err)) setNeedsLogin(true);
    }).finally(() => setReady(true));
  }, [applyTokens, loadBookmarks, logout, refreshTokens]);

  useEffect(() => {
    function onAuthPopupMessage(event: MessageEvent<{ type?: string; code?: string; state?: string; error?: string }>) {
      const popup = authPopup.current;
      if (
        !popup ||
        event.origin !== location.origin ||
        event.source !== popup.window ||
        event.data?.type !== "esstorah-auth-result"
      ) return;
      authPopup.current = null;
      if (event.data.state !== popup.verifier) {
        setError("Érvénytelen bejelentkezési állapot.");
        return;
      }
      if (event.data.error || !event.data.code) {
        setError(event.data.error ? `A bejelentkezés nem sikerült: ${event.data.error}` : "A bejelentkezés nem sikerült.");
        return;
      }
      const code = event.data.code;
      const currentGeneration = generation.current;
      loginPending.current = true;
      void (async () => {
        try {
          const tokens = await postForm("token", {
            code, code_verifier: popup.verifier, redirect_uri: `${location.origin}/`,
          });
          if (generation.current !== currentGeneration) return;
          generation.current++;
          adminRecovery.current.attempted = false;
          refresh.current = "";
          if (!tokens.refresh_token) localStorage.removeItem(REFRESH);
          setBookmarks([]);
          setIsAdmin(false);
          applyTokens(tokens);
          await loadBookmarks();
        } catch (err) {
          setError(err instanceof Error ? err.message : "A bejelentkezés nem sikerült.");
        } finally {
          loginPending.current = false;
        }
      })();
    }
    window.addEventListener("message", onAuthPopupMessage);
    return () => window.removeEventListener("message", onAuthPopupMessage);
  }, [applyTokens, loadBookmarks]);

  useEffect(() => {
    if (!authenticated) return;
    function refreshed() {
      setError("");
      check();
      void loadBookmarks().catch((err: Error) => setError(err.message));
    }
    function check() {
      if (!access.current) return;
      const exp = decode(access.current).exp;
      if (!exp) return;
      if (timer.current) clearTimeout(timer.current);
      const delay = exp * 1000 - Date.now() - 60000;
      timer.current = setTimeout(() => {
        refreshTokens().then(refreshed).catch(onRefreshFailure);
      }, Math.max(5000, delay));
    }
    function onRefreshFailure(err: Error) {
      setError(err.message);
      if (isTerminalRefreshError(err)) {
        setNeedsLogin(true);
      }
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        refreshTokens().then(refreshed).catch(onRefreshFailure);
      }, 30000);
    }
    function visible() {
      if (document.visibilityState !== "visible" || !access.current) return;
      const exp = decode(access.current).exp;
      if (exp && exp * 1000 - Date.now() < 60000) {
        refreshTokens().then(refreshed).catch(onRefreshFailure);
      } else check();
    }
    check();
    document.addEventListener("visibilitychange", visible);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [authenticated, loadBookmarks, refreshTokens, tokenRevision]);

  const login = useCallback(async () => {
    if (loginPending.current) return;
    if (authPopup.current && !authPopup.current.window.closed) {
      authPopup.current.window.focus();
      return;
    }
    loginPending.current = true;
    let popup: Window | null = null;
    try {
      setError("");
      const width = 520;
      const height = 720;
      const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2);
      const top = Math.max(0, window.screenY + (window.outerHeight - height) / 2);
      popup = window.open("about:blank", "_blank", `popup,width=${width},height=${height},left=${left},top=${top}`);
      const response = await fetch(`${API}/auth/config`);
      if (!response.ok) throw new Error("A bejelentkezés nincs beállítva.");
      const config: { issuer: string; clientId: string } = await response.json();
      const discovery = await fetch(`${config.issuer}/.well-known/openid-configuration`);
      if (!discovery.ok) throw new Error("Az azonosító szolgáltatás nem érhető el.");
      const metadata: { authorization_endpoint: string } = await discovery.json();
      const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
      if (popup) {
        if (popup.closed) throw new Error("A bejelentkezési ablakot bezártad. Próbáld újra.");
        popup.sessionStorage.setItem(AUTH_POPUP, "true");
        authPopup.current = { window: popup, verifier };
      } else {
        sessionStorage.setItem(VERIFIER, verifier);
        const current = new URLSearchParams(location.search);
        sessionStorage.setItem(RETURN_PATH, current.has("code") || current.has("error")
          ? location.pathname : `${location.pathname}${location.search}${location.hash}`);
      }
      const params = new URLSearchParams({
        response_type: "code", client_id: config.clientId, redirect_uri: `${location.origin}/`,
        scope: "openid profile email groups offline_access", state: verifier,
        code_challenge: challenge, code_challenge_method: "S256",
      });
      const authorizationUrl = `${metadata.authorization_endpoint}?${params}`;
      if (popup) popup.location.assign(authorizationUrl);
      else location.assign(authorizationUrl);
    } catch (err) {
      if (popup && !popup.closed) popup.close();
      if (authPopup.current?.window === popup) authPopup.current = null;
      setError(err instanceof Error ? err.message : "A bejelentkezés nem sikerült.");
    } finally {
      loginPending.current = false;
    }
  }, []);

  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key === REFRESH) {
        refresh.current = localStorage.getItem(REFRESH) ?? "";
        return;
      }
      if (event.key !== ACCESS) return;
      const currentAccess = localStorage.getItem(ACCESS);
      if (currentAccess === access.current) return;
      if (!currentAccess) logout();
      else {
        try {
          const previousSubject = access.current ? decode(access.current).sub : undefined;
          refresh.current = localStorage.getItem(REFRESH) ?? "";
          const claims = decode(currentAccess);
          if (previousSubject && claims.sub && previousSubject !== claims.sub) {
            generation.current++;
            adminRecovery.current.attempted = false;
            setBookmarks([]);
            setIsAdmin(false);
          }
          applyTokens({ access_token: currentAccess, refresh_token: refresh.current || undefined });
          void loadBookmarks().catch((err: Error) => setError(err.message));
        } catch (err) {
          setError(err instanceof Error ? err.message : "A munkamenet frissítése nem sikerült.");
          logout();
        }
      }
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [applyTokens, loadBookmarks, logout]);

  const toggleBookmark = useCallback(async (item: BookmarkInput) => {
    const currentGeneration = generation.current;
    const existing = bookmarks.find((b) =>
      b.parasha === item.parasha && b.ref === item.ref && b.kind === item.kind && b.text === item.text);
    if (existing) {
      await request(`/bookmarks/${existing.id}`, { method: "DELETE" });
      if (generation.current === currentGeneration) setBookmarks((previous) => previous.filter((b) => b.id !== existing.id));
    } else {
      const response = await request("/bookmarks", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(item),
      });
      const saved: Bookmark = await response.json();
      if (generation.current === currentGeneration) setBookmarks((previous) => [saved, ...previous.filter((b) => b.id !== saved.id)]);
    }
  }, [bookmarks, request]);

  return (
    <AuthContext.Provider value={{ ready, authenticated, isAdmin, name, error, needsLogin, bookmarks, login, logout, toggleBookmark, request }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("AuthProvider is missing");
  return context;
}
