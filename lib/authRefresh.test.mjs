import { strict as assert } from "node:assert";
import { test } from "node:test";
import { MissingRefreshTokenError, refreshStoredTokens, requestWithRefresh } from "./authRefresh.ts";

test("admin check refreshes a rejected token once and retries with the new token", async () => {
  const recovery = { attempted: false };
  const sent = [];
  let refreshes = 0;
  const send = async (token) => {
    sent.push(token);
    return new Response(null, { status: token === "old" ? 401 : 200 });
  };
  const response = await requestWithRefresh(send, "old", async () => {
    refreshes++;
    return "new";
  }, recovery);
  assert.equal(response.status, 200);
  assert.deepEqual(sent, ["old", "new"]);
  assert.equal(refreshes, 1);
  assert.equal(recovery.attempted, false);
});

test("repeated admin failures do not cause a refresh loop", async () => {
  const recovery = { attempted: false };
  let refreshes = 0;
  const send = async () => new Response(null, { status: 401 });
  const refresh = async () => { refreshes++; return "new"; };
  assert.equal((await requestWithRefresh(send, "old", refresh, recovery)).status, 401);
  assert.equal((await requestWithRefresh(send, "new", refresh, recovery)).status, 401);
  assert.equal(refreshes, 1);
  assert.equal(recovery.attempted, true);
});

test("admin refresh failure propagates and a later successful check permits recovery", async () => {
  const recovery = { attempted: false };
  await assert.rejects(requestWithRefresh(
    async () => new Response(null, { status: 401 }), "old",
    async () => { throw new MissingRefreshTokenError(); }, recovery,
  ), MissingRefreshTokenError);
  assert.equal(recovery.attempted, true);
  await requestWithRefresh(async () => new Response(null, { status: 200 }), "new", async () => "unused", recovery);
  assert.equal(recovery.attempted, false);
});

test("other requests still retry 401, but not other failure statuses", async () => {
  let refreshes = 0;
  const refresh = async () => { refreshes++; return "new"; };
  const send = async (token) => new Response(null, { status: token === "old" ? 401 : 204 });
  assert.equal((await requestWithRefresh(send, "old", refresh)).status, 204);
  assert.equal((await requestWithRefresh(async () => new Response(null, { status: 403 }), "old", refresh)).status, 403);
  assert.equal(refreshes, 1);
});

function setup() {
  const data = new Map([["access", "old"], ["refresh", "refresh-old"]]);
  const storage = { getItem: (key) => data.get(key) ?? null };
  let queue = Promise.resolve();
  const locks = {
    request: (_name, run) => {
      const result = queue.then(run);
      queue = result.then(() => {}, () => {});
      return result;
    },
  };
  const options = {
    storage, locks, accessKey: "access", refreshKey: "refresh", accessToken: "old",
    isCurrent: () => true,
    isUsable: (token) => token !== "old",
    apply: (tokens) => {
      if (tokens.refresh_token) data.set("refresh", tokens.refresh_token);
      data.set("access", tokens.access_token);
    },
  };
  return { data, options };
}

test("concurrent tabs reuse the token refreshed under the cross-tab lock", async () => {
  const { data, options } = setup();
  let calls = 0;
  const exchange = async (token) => {
    calls++;
    assert.equal(token, "refresh-old");
    await new Promise((resolve) => setTimeout(resolve, 10));
    return { access_token: "new", refresh_token: "refresh-new" };
  };
  assert.deepEqual(await Promise.all([
    refreshStoredTokens({ ...options, exchange }),
    refreshStoredTokens({ ...options, exchange }),
  ]), ["new", "new"]);
  assert.equal(calls, 1);
  assert.equal(data.get("refresh"), "refresh-new");
});

test("a delayed refresh cannot overwrite sign-out or a newer session", async () => {
  for (const signOut of [true, false]) {
    const { data, options } = setup();
    let finish;
    const exchange = () => new Promise((resolve) => { finish = resolve; });
    const result = refreshStoredTokens({ ...options, locks: undefined, exchange });
    if (signOut) {
      data.delete("access");
      data.delete("refresh");
    } else {
      data.set("access", "newer");
      data.set("refresh", "refresh-newer");
    }
    finish({ access_token: "late", refresh_token: "refresh-late" });
    if (signOut) await assert.rejects(result, /megváltozott/);
    else assert.equal(await result, "newer");
    assert.equal(data.get("access"), signOut ? undefined : "newer");
    assert.equal(data.get("refresh"), signOut ? undefined : "refresh-newer");
  }
});

test("refresh failures and a missing refresh token leave stored credentials intact", async () => {
  const { data, options } = setup();
  await assert.rejects(refreshStoredTokens({
    ...options, exchange: async () => { throw new Error("offline"); },
  }), /offline/);
  assert.equal(data.get("access"), "old");
  assert.equal(data.get("refresh"), "refresh-old");
  data.delete("refresh");
  await assert.rejects(refreshStoredTokens({
    ...options, exchange: async () => { throw new Error("unexpected"); },
  }), MissingRefreshTokenError);
  assert.equal(data.get("access"), "old");
});

test("a failed refresh adopts another tab's completed rotation", async () => {
  const { data, options } = setup();
  let fail;
  const result = refreshStoredTokens({
    ...options,
    locks: undefined,
    exchange: () => new Promise((_resolve, reject) => { fail = reject; }),
  });
  data.set("refresh", "refresh-new");
  data.set("access", "new");
  fail(new Error("invalid_grant"));
  assert.equal(await result, "new");
  assert.equal(data.get("refresh"), "refresh-new");
});

test("a waiting tab refreshes the latest token if the new access token also expired", async () => {
  const { data, options } = setup();
  data.set("access", "expired-new");
  data.set("refresh", "refresh-new");
  const result = await refreshStoredTokens({
    ...options,
    isUsable: () => false,
    exchange: async (token) => {
      assert.equal(token, "refresh-new");
      return { access_token: "fresh", refresh_token: "refresh-fresh" };
    },
  });
  assert.equal(result, "fresh");
  assert.equal(data.get("refresh"), "refresh-fresh");
});
