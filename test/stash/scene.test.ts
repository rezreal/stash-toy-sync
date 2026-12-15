import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fetchScene } from "../../src/stash/scene.ts";

function fakeFetch(data: unknown, calls: { url: string; body: { query: string; variables: Record<string, unknown> } }[]) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(data), { status: 200 });
  }) as typeof fetch;
}

describe("fetchScene", () => {
  it("asks for what the scene page's props carry and returns the scene", async () => {
    const calls: { url: string; body: { query: string; variables: Record<string, unknown> } }[] = [];
    const scene = { id: "7", title: "Seven", interactive: true, custom_fields: { toysync_map: "{}" }, files: [{ id: "1", fingerprints: [{ type: "oshash", value: "abc" }] }], tags: [{ name: "edging", aliases: [] }] };
    const got = await fetchScene("7", { fetchImpl: fakeFetch({ data: { findScene: scene } }, calls), baseUrl: "http://stash.local/" });
    assert.deepEqual(got, scene);
    assert.equal(calls[0]!.url, "http://stash.local/graphql");
    assert.deepEqual(calls[0]!.body.variables, { id: "7" });
    for (const field of ["interactive", "custom_fields", "fingerprints", "aliases", "title"]) assert.ok(calls[0]!.body.query.includes(field), field);
  });

  it("undefined for an unknown scene; rejects on errors", async () => {
    assert.equal(await fetchScene("9", { fetchImpl: fakeFetch({ data: { findScene: null } }, []), baseUrl: "http://stash.local/" }), undefined);
    await assert.rejects(fetchScene("9", { fetchImpl: fakeFetch({ errors: [{ message: "nope" }] }, []), baseUrl: "http://stash.local/" }), /nope/);
  });
});
