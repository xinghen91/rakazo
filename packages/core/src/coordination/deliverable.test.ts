import { describe, expect, it } from "vitest";
import type { CoordinationDeliveryInput } from "./deliverable.js";
import { coordinationOutputVersion, mergeCoordinationDeliverable as merge } from "./deliverable.js";
import type { CoordinationNode, CoordinationNodeState } from "./types.js";

type Source = CoordinationDeliveryInput["sources"][number];
type Confirmation = NonNullable<CoordinationDeliveryInput["confirmation"]>;
const hash = (character: string) => character.repeat(64);
function file(id: string, sha256 = hash("f")) {
  return {
    ref: `artifact:${id}`,
    name: "inventory.csv",
    version: hash(id),
    fileVersion: 1,
    sha256,
    size: 12,
    summary: "not a trusted description",
    storageKey: "private storage location",
  };
}

async function fixture() {
  const nodes: Record<string, CoordinationNodeState> = {};
  const sources: Source[] = [];
  const steps: CoordinationNode[] = [];
  const input: CoordinationDeliveryInput = {
    rootTicketId: "order",
    planVersion: 1,
    deliveryVersion: 1,
    plan: {
      title: "Stock",
      summary: "Count stock",
      facts: [],
      rules: [],
      nodes: steps,
      deliverables: ["report-b"],
    },
    state: { nodes },
    sources,
  };
  for (const key of ["a", "b"]) {
    const output = `report-${key}`;
    steps.push({
      key,
      title: key,
      role: "Analyst",
      output,
      needs: [],
      fields: [{ key: "stock", type: "number", unit: "pieces" }],
    });
    const message = {
      ref: key === "a" ? "comment:a" : "message:b",
      version: hash(key),
      text: "private message body",
    };
    sources.push({ nodeKey: key, round: 1, runId: `run-${key}`, files: [], message });
    nodes[key] = {
      status: "accepted",
      expectedVersion: message.version,
      evidence: {
        ref: message.ref,
        output,
        version: message.version,
        fields: { stock: 10 },
        authorId: `bot-${key}`,
        review: { reviewerId: "reviewer", decision: "accepted", version: message.version },
      },
    };
  }
  async function acceptFiles(index: number, files: Source["files"]) {
    const source = sources[index]!;
    source.files = files;
    const current = nodes[source.nodeKey]!;
    const evidence = current.evidence!;
    const version = (await coordinationOutputVersion(source))!;
    current.expectedVersion = evidence.version = evidence.review!.version = version;
    evidence.ref = source.message?.ref ?? files![0]!.ref;
  }
  return { input, nodes, sources, steps, acceptFiles };
}

async function decide(input: CoordinationDeliveryInput): Promise<Confirmation> {
  const pending = await merge(input);
  if (pending.status !== "needs_confirmation") throw new Error("Expected a pending confirmation");
  return {
    digest: pending.digest,
    reviewerId: "manager",
    reason: "Confirmed physical count",
    decision: "confirmed",
    choices: pending.conflicts.map(({ key, alternatives }) => {
      const { nodeKey, ref } = alternatives[1]!;
      return { key, nodeKey, ref };
    }),
  };
}

describe("versioned internal coordination deliveries", () => {
  it("combines only the reviewed file set, preserving stored review digests", async () => {
    const { input, acceptFiles, sources } = await fixture();
    const source = sources[0]!;
    expect(await coordinationOutputVersion(source)).toBe(source.message!.version);
    const first = file("c");
    const second = { ...file("d"), name: "evidence.csv" };
    expect(await coordinationOutputVersion({ runId: source.runId, files: [first] })).toMatch(
      /^[a-f0-9]{64}$/,
    );
    expect(await coordinationOutputVersion({ runId: source.runId, files: [] })).toBeNull();
    expect(
      await coordinationOutputVersion({ runId: source.runId, files: [first, first] }),
    ).toBeNull();
    await acceptFiles(0, [first, second]);
    const original = await merge(input);
    expect(original.status).toBe("ready");
    expect(JSON.stringify(original)).not.toMatch(/storageKey|private|not a trusted description/);
    source.files = [second, first];
    expect(await merge(input)).toEqual(original);
    for (const files of [
      null,
      [],
      [first],
      [first, { ...second, fileVersion: 2, version: hash("e") }],
    ]) {
      source.files = files;
      expect(await merge(input)).toMatchObject({ status: "blocked", reason: "incomplete" });
    }
  });

  it("deduplicates equal values and file contents without losing provenance", async () => {
    const { input, acceptFiles, sources } = await fixture();
    delete sources[0]!.message;
    await acceptFiles(0, [file("a")]);
    await acceptFiles(1, [{ ...file("b"), name: "INVENTORY.csv" }]);
    const result = await merge(input);
    if (result.status !== "ready") throw new Error("Expected an internal delivery");
    expect(result.conflicts).toEqual([]);
    expect(result.merged.map((item) => item.key)).toEqual(["field:stock", "file:inventory.csv"]);
    expect(result.sources.map((item) => item.runId)).toEqual(["run-a", "run-b"]);
    expect(result.sources[0]?.ref).toBe("artifact:a");
    sources.reverse();
    expect(await merge(input)).toEqual(result);
  });

  it("keeps dissenting authors and requires an existing source for every conflict", async () => {
    const { input, nodes, acceptFiles } = await fixture();
    nodes.b!.evidence!.fields = { stock: 12 };
    await acceptFiles(0, [file("a")]);
    await acceptFiles(1, [file("b", hash("e"))]);
    const pending = await merge(input);
    expect(pending.status).toBe("needs_confirmation");
    expect(pending.conflicts).toHaveLength(2);
    expect(pending.conflicts[0]?.alternatives).toMatchObject([
      { value: 10, authorId: "bot-a" },
      { value: 12, authorId: "bot-b" },
    ]);
    expect(pending).not.toHaveProperty("receipt");
    const decision = await decide(input);
    const [field, artifact] = decision.choices;
    for (const change of [
      { choices: [] },
      { choices: [field!, field!] },
      { choices: [field!, { ...artifact!, ref: "artifact:injected" }] },
      { reason: " " },
      { reviewerId: "" },
    ]) {
      const confirmation = { ...decision, ...change };
      expect(await merge({ ...input, confirmation })).toMatchObject({
        status: "blocked",
        reason: "invalid_confirmation",
      });
    }
    const final = await merge({ ...input, confirmation: decision });
    expect(final).toMatchObject({
      status: "ready",
      conflicts: pending.conflicts,
      confirmation: { reviewerId: "manager", reason: decision.reason },
      merged: [
        { value: 12, nodeKey: "b" },
        { ref: "artifact:b", value: hash("e") },
      ],
    });
  });

  it("detects unit and type disagreements without numeric conversion", async () => {
    const { input, nodes, steps } = await fixture();
    steps[1]!.fields![0]!.unit = "boxes";
    expect((await merge(input)).status).toBe("needs_confirmation");
    steps[1]!.fields = [{ key: "stock", type: "string", unit: "pieces" }];
    nodes.b!.evidence!.fields = { stock: "10" };
    expect((await merge(input)).status).toBe("needs_confirmation");
  });

  it("requires a fresh decision when a dissenting report is reviewed again", async () => {
    const { input, nodes } = await fixture();
    const dissent = nodes.a!.evidence!;
    dissent.fields = { stock: 8 };
    const original = await decide(input);
    expect(original.choices).toEqual([{ key: "field:stock", nodeKey: "b", ref: "message:b" }]);

    dissent.review!.decision = "rejected";
    const blocked = await merge({ ...input, confirmation: original });
    expect(blocked).toMatchObject({
      status: "blocked",
      reason: "incomplete",
      checklist: [
        { nodeKey: "a", status: "rejected", reason: "evidence" },
        { nodeKey: "b", status: "accepted" },
      ],
    });
    expect(blocked).not.toHaveProperty("receipt");

    dissent.review = {
      reviewerId: "second-reviewer",
      decision: "accepted",
      version: dissent.version,
    };
    expect(await merge({ ...input, confirmation: original })).toMatchObject({
      status: "blocked",
      reason: "stale_confirmation",
    });
    const fresh = await decide(input);
    expect(fresh.choices).toEqual(original.choices);
    expect(fresh.digest).not.toBe(original.digest);
    expect(await merge({ ...input, confirmation: fresh })).toMatchObject({
      status: "ready",
      sources: [{ nodeKey: "a", reviewerId: "second-reviewer" }, { nodeKey: "b" }],
      conflicts: [
        {
          alternatives: [
            { value: 8, authorId: "bot-a" },
            { value: 10, authorId: "bot-b" },
          ],
        },
      ],
      merged: [{ key: "field:stock", nodeKey: "b", value: 10 }],
    });
  });

  it("resolves fields and files separately and never overwrites a confirmed choice on replay", async () => {
    const { input, nodes, acceptFiles } = await fixture();
    nodes.b!.evidence!.fields = { stock: 12 };
    await acceptFiles(0, [file("a")]);
    await acceptFiles(1, [file("b", hash("e"))]);
    const bothFromB = await decide(input);
    const confirmation = {
      ...bothFromB,
      reason: "Use the physical count with the signed inventory sheet",
      choices: [
        { key: "file:inventory.csv", nodeKey: "a", ref: "artifact:a" },
        { key: "field:stock", nodeKey: "b", ref: "message:b" },
      ],
    };
    const first = await merge({ ...input, confirmation });
    if (first.status !== "ready") throw new Error("Expected a confirmed delivery");
    expect(first.merged).toMatchObject([
      { key: "field:stock", nodeKey: "b", value: 12, authorId: "bot-b" },
      { key: "file:inventory.csv", nodeKey: "a", value: hash("f"), authorId: "bot-a" },
    ]);
    const replay = { ...input, previous: first.receipt };
    expect(
      await merge({
        ...replay,
        confirmation: { ...confirmation, choices: [...confirmation.choices].reverse() },
      }),
    ).toMatchObject({ status: "unchanged", receipt: first.receipt, merged: first.merged });
    const revised = { ...confirmation, choices: bothFromB.choices };
    expect(await merge({ ...replay, confirmation: revised })).toMatchObject({
      status: "blocked",
      reason: "reopen_required",
    });
    const reopened = { ...replay, deliveryVersion: 2 };
    expect(await merge({ ...reopened, confirmation: revised })).toMatchObject({
      status: "blocked",
      reason: "stale_confirmation",
    });
    const second = await merge({ ...reopened, confirmation: await decide(reopened) });
    expect(second).toMatchObject({
      status: "ready",
      receipt: { deliveryVersion: 2 },
      conflicts: first.conflicts,
      merged: [first.merged[0], { key: "file:inventory.csv", nodeKey: "b", value: hash("e") }],
    });
  });

  it("binds a human decision to this ticket, plan, run, author and exact source set", async () => {
    const { input, nodes, sources, acceptFiles } = await fixture();
    input.requireConfirmation = true;
    const confirmation = await decide(input);
    expect(
      await merge({ ...input, confirmation: { ...confirmation, decision: "rejected" } }),
    ).toMatchObject({ status: "blocked", reason: "rejected" });
    input.confirmation = confirmation;
    expect((await merge(input)).status).toBe("ready");
    for (const change of [
      { rootTicketId: "another" },
      { planVersion: 2 },
      { sources: [{ ...sources[0]!, runId: "rerun", round: 2 }, sources[1]!] },
    ])
      expect(await merge({ ...input, ...change })).toMatchObject({ reason: "stale_confirmation" });
    nodes.b!.evidence!.authorId = "another";
    expect(await merge(input)).toMatchObject({ reason: "stale_confirmation" });
    nodes.b!.evidence!.authorId = "bot-b";
    await acceptFiles(0, [file("c")]);
    expect(await merge(input)).toMatchObject({ reason: "stale_confirmation" });
  });

  it("respects required reviews, approval gates and dependency pins even after confirmation", async () => {
    const { input, nodes, steps } = await fixture();
    input.requireConfirmation = true;
    input.confirmation = await decide(input);
    const b = nodes.b!;
    steps[1]!.needs = ["a"];
    expect(await merge(input)).toMatchObject({
      status: "blocked",
      checklist: [{ status: "accepted" }, { reason: "stale_inputs" }],
    });
    b.inputVersions = { a: nodes.a!.evidence!.version };
    steps[1]!.approval = "manager";
    expect((await merge(input)).status).toBe("blocked");
    b.approval = "approved";
    steps[1]!.independentReview = true;
    b.evidence!.review!.reviewerId = b.evidence!.authorId!;
    expect((await merge(input)).status).toBe("blocked");
    b.evidence!.review!.reviewerId = "reviewer";
    b.status = "completed";
    expect((await merge(input)).status).toBe("blocked");
    b.status = "accepted";
    b.expectedVersion = hash("c");
    expect((await merge(input)).status).toBe("blocked");
  });

  it("invalidates the confirmation after a fact or predecessor changes, without disclosing the facts", async () => {
    const { input, nodes, steps } = await fixture();
    input.plan.facts.push({
      key: "order",
      type: "string",
      value: "private order",
      source: "brief",
    });
    steps[1]!.inputs = ["order"];
    input.requireConfirmation = true;
    input.confirmation = await decide(input);
    input.state.facts = { order: "private order" };
    const unchanged = await merge(input);
    expect(unchanged.status).toBe("ready");
    expect(JSON.stringify(unchanged)).not.toContain("private order");
    input.state.facts.order = "revised order";
    expect(await merge(input)).toMatchObject({ status: "blocked", reason: "stale_confirmation" });
    delete input.state.facts;
    steps[1]!.needs = ["a"];
    nodes.b!.inputVersions = { a: nodes.a!.evidence!.version };
    expect(await merge(input)).toMatchObject({ status: "blocked", reason: "stale_confirmation" });
  });

  it("never substitutes an ambiguous run or accepts a duplicate source after a late callback", async () => {
    const { input, sources } = await fixture();
    sources.push({ ...sources[0]!, round: 2, runId: "new-run" });
    expect(await merge(input)).toMatchObject({ status: "blocked", reason: "incomplete" });
    sources.pop();
    sources[1]!.runId = sources[0]!.runId;
    expect(await merge(input)).toMatchObject({ status: "blocked", reason: "incomplete" });
  });

  it("excludes skipped branches and blocks unknown conditions or missing evidence", async () => {
    const { input, nodes, steps } = await fixture();
    input.plan.facts.push({ key: "include", type: "boolean", value: null, source: "order" });
    input.plan.rules.push({
      id: "check",
      source: "order",
      description: "Include?",
      test: { fact: "include" },
    });
    steps[0]!.condition = "check";
    expect((await merge(input)).status).toBe("blocked");
    input.state.facts = { include: false };
    expect(await merge(input)).toMatchObject({ status: "ready", sources: [{ nodeKey: "b" }] });
    input.state.facts = { include: true };
    delete nodes.a!.evidence;
    expect((await merge(input)).status).toBe("blocked");
  });

  it("replays the same receipt, requires reopening for changes and retains the old edition", async () => {
    const { input, sources } = await fixture();
    const first = await merge(input);
    if (first.status !== "ready") throw new Error("Expected the first delivery");
    const previous = structuredClone(first.receipt);
    input.previous = previous;
    expect(await merge(input)).toMatchObject({ status: "unchanged", receipt: previous });
    sources[0]!.round++;
    sources[0]!.runId = "replacement";
    expect(await merge(input)).toMatchObject({ status: "blocked", reason: "reopen_required" });
    input.deliveryVersion = 3;
    expect(await merge(input)).toMatchObject({ status: "blocked", reason: "stale_delivery" });
    input.deliveryVersion = 2;
    const next = await merge(input);
    if (next.status !== "ready") throw new Error("Expected a reopened delivery");
    expect(next.receipt.publicationKey).not.toBe(previous.publicationKey);
    expect(first.receipt).toEqual(previous);
    expect(await merge({ ...input, previous: next.receipt })).toMatchObject({
      status: "unchanged",
    });
    expect(await merge({ ...input, previous: next.receipt, deliveryVersion: 1 })).toMatchObject({
      status: "blocked",
      reason: "stale_delivery",
    });
  });
});
