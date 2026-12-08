import { strict as assert } from "node:assert";
import { test } from "node:test";
import { MissingRefreshTokenError, refreshStoredTokens } from "./authRefresh.ts";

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
