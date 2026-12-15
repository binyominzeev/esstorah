export type Tokens = { access_token: string; refresh_token?: string; id_token?: string };

export class MissingRefreshTokenError extends Error {
  constructor() {
    super("A munkamenet nem frissíthető; jelentkezz be újra.");
  }
}

export async function requestWithRefresh(
  send: (token: string) => Promise<Response>,
  token: string,
  refresh: () => Promise<string>,
  adminRecovery?: { attempted: boolean },
): Promise<Response> {
  let response = await send(token);
  if (response.status === 401 && (!adminRecovery || !adminRecovery.attempted)) {
    if (adminRecovery) adminRecovery.attempted = true;
    response = await send(await refresh());
  }
  if (adminRecovery && response.ok) adminRecovery.attempted = false;
  return response;
}

type RefreshOptions = {
  storage: Pick<Storage, "getItem">;
  locks?: Pick<LockManager, "request">;
  accessKey: string;
  refreshKey: string;
  accessToken: string;
  isCurrent: () => boolean;
  isUsable: (token: string) => boolean;
  exchange: (refreshToken: string) => Promise<Tokens>;
  apply: (tokens: Tokens) => void;
};

export async function refreshStoredTokens(options: RefreshOptions): Promise<string> {
  const { storage, locks, accessKey, refreshKey, accessToken, isCurrent, isUsable, exchange, apply } = options;
  const run = async () => {
    if (!isCurrent()) throw new Error("A munkamenet megszűnt.");
    const storedAccess = storage.getItem(accessKey);
    const storedRefresh = storage.getItem(refreshKey);
    if (!storedAccess) throw new Error("A munkamenet megszűnt.");
    if (storedAccess !== accessToken && isUsable(storedAccess)) {
      apply({ access_token: storedAccess, refresh_token: storedRefresh ?? undefined });
      return storedAccess;
    }
    if (!storedRefresh) throw new MissingRefreshTokenError();

    let tokens: Tokens;
    try {
      tokens = await exchange(storedRefresh);
    } catch (error) {
      if (!isCurrent()) throw new Error("A munkamenet megszűnt.");
      const latestAccess = storage.getItem(accessKey);
      const latestRefresh = storage.getItem(refreshKey);
      if (latestAccess && latestAccess !== storedAccess && isUsable(latestAccess)) {
        apply({ access_token: latestAccess, refresh_token: latestRefresh ?? undefined });
        return latestAccess;
      }
      if (latestAccess !== storedAccess || latestRefresh !== storedRefresh) {
        throw new Error("A munkamenet időközben megváltozott; próbáld újra.");
      }
      throw error;
    }
    if (!isCurrent()) throw new Error("A munkamenet megszűnt.");
    const latestAccess = storage.getItem(accessKey);
    const latestRefresh = storage.getItem(refreshKey);
    if (latestAccess !== storedAccess || latestRefresh !== storedRefresh) {
      if (latestAccess && latestAccess !== storedAccess && isUsable(latestAccess)) {
        apply({ access_token: latestAccess, refresh_token: latestRefresh ?? undefined });
        return latestAccess;
      }
      throw new Error("A munkamenet időközben megváltozott; próbáld újra.");
    }
    apply(tokens);
    return tokens.access_token;
  };
  return locks ? locks.request("esstorah.auth.refresh", run) : run();
}
