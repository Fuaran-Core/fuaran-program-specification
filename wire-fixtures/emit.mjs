// SPDX-License-Identifier: Apache-2.0
//
// The resident emitter for the program wire conformance corpus — written
// against PROGRAM_WIRE.md alone, in a language and runtime other than the
// reference host's.
//
// Its job is triangulation, not coverage. One emitter cannot tell its own
// accidents from the format: whatever it does becomes "the format" simply
// because it is the only thing producing bytes. So this script holds the
// same reference VALUES as unstamped models, applies the ordering and
// encoding rules as the specification states them, and compares its output
// byte-for-byte against the committed fixtures. A divergence is a
// specification bug by definition — either the text failed to state a rule,
// or it stated one the reference host does not follow.
//
// It is not the only one. `emit-independent.mjs` beside it derives the same
// documents from the same text in a second, separately written pass, and
// `compare-emitters.mjs` byte-compares the two. Where they disagree the
// finding is about the TEXT — it failed to determine something one of them
// decided — and the remedy is in the text, never in whichever emitter looks
// wrong. This is the emitter that WRITES; the other deliberately cannot.
//
// Zero dependencies; Node's own crypto and fs only. No build step.
//
//   node emit.mjs             # check against the committed corpus
//   node emit.mjs --write     # rewrite the round-trip documents + digests
//   node emit.mjs --emit-json # dump {file: document} for the comparison
//
// Scope, stated honestly per family:
//
//   handler / server-effect / invocation / outcome / cross-layer
//     Full independent derivation of everything PROGRAM_WIRE.md specifies:
//     the envelopes, member presence, Ordinal member ordering (§2.3), the
//     omit-don't-null rule (§2.5), and the derived replay classification of
//     §7.4 together with the reasons of §7.5 — all recomputed here from the
//     stage models rather than read off the manifest, because a derivation
//     nobody re-derives is a constant with a longer name.
//
//   client-effect
//     Derived through a DIFFERENT encoder, deliberately: §5.2's envelope
//     predates the specification and orders its members by declaration
//     rather than Ordinally. Encoding it with the ordinal encoder would
//     silently "fix" the exception the corpus exists to pin, so the two
//     encoders are separate functions here and the exception is a fact
//     about the code rather than a note in a comment.
//
//   referenced positions (§3)
//     Actions, tree-ops, sources and pipelines are modelled as plain values
//     and encoded through the SAME ordinal encoder. That derives their
//     ORDERING and escaping independently; it does not derive their
//     SEMANTICS, which belong to the specifications §3 names and are
//     certified against their own corpora.
//
//   the toy subject (§10.7)
//     The same document families with the toy witness's vocabulary (§10.6)
//     in the referenced positions. The toy IS owned by the specification,
//     so here the emitter derives more than ordering: the replay
//     classification of a toy handler is walked over the toy's own cases, by
//     the table §10.7 gives, and never borrowed from the walk above.
//
// Reject vectors are not emitted: they are documents an implementation must
// REFUSE, so reproducing their bytes proves nothing. Certify against them by
// feeding each to your own reader and requiring the refusal class the
// manifest names.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// ── canonical encoding (§2) ──────────────────────────────────────────

/** §2.7 — escape `"`, `\` and the control range, and nothing else. */
const escape = (s) => {
  let out = "";
  for (const ch of s) {
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch < " ") out += "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
    else out += ch;
  }
  return out;
};

/**
 * §5.2 — the same rule with the one difference that section states outright:
 * the client-effect family's encoder spells the three common control
 * characters with their short escapes rather than as `\u00xx`, so a document
 * carrying one differs from what the canonical encoder would produce. It is
 * implemented rather than assumed equal, because an encoder silently
 * canonical here would be one more way to erase the exception the family
 * exists to pin — and `client-effect/control-characters.json` now carries all
 * three, so the rule is held by bytes rather than by this comment.
 */
const SHORT = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };
const escapeAsEmitted = (s) => {
  let out = "";
  for (const ch of s) {
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (SHORT[ch]) out += SHORT[ch];
    else if (ch < " ") out += "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
    else out += ch;
  }
  return out;
};

const str = (s) => '"' + escape(s) + '"';
const strAsEmitted = (s) => '"' + escapeAsEmitted(s) + '"';
const num = (n) => String(n);
const bool = (b) => (b ? "true" : "false");

/**
 * §2.3 — object members ordered by Ordinal comparison of their keys, and
 * §2.5 — a member whose value is `undefined` is OMITTED, never nulled. There
 * is no path in this encoder that can emit the token `null`, which is how
 * the rule is enforced rather than remembered.
 */
const enc = (value) => {
  if (value === null || value === undefined) throw new Error("the wire has no null (§2.5)");
  if (typeof value === "string") return str(value);
  if (typeof value === "boolean") return bool(value);
  if (typeof value === "number") return num(value);
  if (Array.isArray(value)) return "[" + value.map(enc).join(",") + "]";

  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return "{" + keys.map((k) => str(k) + ":" + enc(value[k])).join(",") + "}";
};

/**
 * §5.2's enumerated exception: members in DECLARATION order, discriminator
 * member `kind`. A separate function on purpose — see the header.
 */
const encDeclared = (pairs) =>
  "{" +
  pairs.map(([k, v]) => strAsEmitted(k) + ":" + (typeof v === "string" ? strAsEmitted(v) : enc(v))).join(",") +
  "}";

const sha256Hex = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

// ── referenced values (§3) ───────────────────────────────────────────
// Modelled, not quoted: the ordinal encoder derives their bytes.

const removeNode = (target) => ({ $type: "RemoveNode", target });
// An op that addresses by POSITION within a parent's children rather than by
// naming a node: the shape §7.4 contrasts an absolute address with.
const reorderChildren = (parentId, newOrder) => ({ $type: "ReorderChildren", newOrder, parentId });
const setState = (key, value) => ({ $type: "SetState", key, value });
const setStateFrom = (key, valueFrom) => ({ $type: "SetState", key, valueFrom });
const selection = (nodeId, field) => ({ $type: "Selection", field, nodeId });
const call = (endpoint) => ({ $type: "Call", endpoint });
const chain = (ops) => ({ $type: "Chain", ops });
const navigate = (route) => ({ $type: "Navigate", route });
const refSource = (name) => ({ ref: name, schema: [] });
const limit = (n, offset) => ({ $type: "limit", n, offset });

// ── the model vocabulary ─────────────────────────────────────────────

const compute = (action) => ({ $type: "Compute", action });
const effect = (e) => ({ $type: "Effect", effect: e });

const runQuery = (name, source, pipeline) => ({ $type: "RunQuery", name, pipeline, source });
const applyOps = (ops) => ({ $type: "ApplyOps", ops });
const hostCall = (fn, args, into) => ({ $type: "HostCall", args, fn, into });
const emitPatch = (ops) => ({ $type: "EmitPatch", ops });
const notify = (channel, payload) => ({ $type: "Notify", channel, payload });
// Format version 3: a finding the program reports into its trace (§5.1).
const finding = (code, severity, message) => ({ $type: "Report", code, message, severity });

const handler = (name, stages) => ({ $type: "Handler", name, stages });

// ── §7.4 / §7.5 — the derived replay classification, re-derived ──────
//
// The REASONS are the primitive and the classification is derived from
// them, which is what §7.5 requires and not merely a convenient ordering:
// a host holding two independent walks holds two copies of one rule, and a
// reason that disagrees with the verdict it explains is read as the
// explanation of it.
//
// `unsafe` dominates `unknown`, which dominates `safe`: a handler's
// classification is the strongest claim its weakest stage permits.

const RANK = { safe: 0, unknown: 1, unsafe: 2 };
const worst = (a, b) => (RANK[a] >= RANK[b] ? a : b);

/** §7.5 — the grade each token of the closed defect vocabulary forces. */
const GRADE = {
  "opaque-host-call": "unsafe",
  "outbound-notification": "unsafe",
  // A read under a host evaluator the host could not declare a pure read: the
  // vector's declared `queryEvaluator` is `reaching` (§7.4).
  "staged-query": "unsafe",
  "relative-addressing": "unknown",
  "non-literal-write": "unknown",
  "undecidable-action": "unknown",
  // Reachable only from a value a host built itself — never from a document,
  // so no vector carries it. Present here because the table is closed.
  "unencodable-op": "unknown",
};

const distinct = (xs) => xs.filter((x, i) => xs.indexOf(x) === i);

/** An op is provably re-runnable when it addresses a target absolutely. */
const opDefects = (op) =>
  typeof op.target === "string" && op.target.length > 0 ? [] : ["relative-addressing"];

const actionDefects = (action) => {
  switch (action.$type) {
    // A call inside a stage is inert (§4.2), so re-running it changes nothing.
    case "Call":
      return [];
    case "Chain":
      return distinct(action.ops.flatMap(actionDefects));
    case "SetState":
      // A literal write is re-runnable; a write whose value comes from a
      // binding is resolved against a store that has moved.
      return action.valueFrom === undefined ? [] : ["non-literal-write"];
    default:
      return ["undecidable-action"];
  }
};

// `query` is the host posture the vector declares (§7.4): `reaching` stages a
// read like a host call; absent, or `pure-read`, a read reaches nothing.
const effectDefects = (e, query) => {
  switch (e.$type) {
    case "RunQuery":
      return query === "reaching" ? ["staged-query"] : [];
    case "ApplyOps":
    case "EmitPatch":
      return e.ops.flatMap(opDefects);
    case "HostCall":
      return ["opaque-host-call"];
    case "Notify":
      return ["outbound-notification"];
    // A report records a finding and reaches nothing: a second run records the
    // same finding (§7.4).
    case "Report":
      return [];
    default:
      return ["undecidable-action"];
  }
};

/**
 * §7.5 — reasons in stage order, DISTINCT within a stage and never merged
 * across stages: nine relatively-addressed ops in one effect are one fact
 * about that stage, and two stages carrying the same defect are two places
 * to go and look.
 */
const replayReasons = (h, walk = actionDefects, query = undefined) =>
  h.stages.flatMap((s, stage) =>
    distinct(s.$type === "Compute" ? walk(s.action) : effectDefects(s.effect, query)).map((defect) => ({
      stage,
      defect,
    })),
  );

const replaySafety = (h, walk = actionDefects, query = undefined) =>
  replayReasons(h, walk, query).reduce((acc, r) => worst(acc, GRADE[r.defect]), "safe");

// ── §10.7 — the toy subject's action walk ────────────────────────────
//
// The toy's cases are the algebra's shapes (§10.6), and §10.7 tabulates what
// each contributes. Two of them are why the table exists rather than §7.4's
// list being reused by name: a repeat over a LITERAL bound and an iteration
// over a literal collection re-run their bodies and nothing else, so they are
// as re-runnable as those bodies — §7.4 never had a repeat or an iteration to
// say that about.

const toyActionDefects = (action) => {
  switch (action.$type) {
    // The toy's call: inert inside a stage (§4.2), exactly as `Call` is.
    case "Ring":
      return [];
    case "Seq":
      return distinct(action.actions.flatMap(toyActionDefects));
    // A write carrying `from` is resolved at dispatch, whatever `from` holds.
    case "Put":
      return action.from === undefined ? [] : ["non-literal-write"];
    // Which arm re-runs is decided against a store that has moved — and either
    // arm may be the one, so both are read.
    case "Pick":
      return distinct([
        "undecidable-action",
        ...toyActionDefects(action.whenTrue),
        ...toyActionDefects(action.whenFalse),
      ]);
    case "Times":
      return typeof action.bound === "number"
        ? toyActionDefects(action.body)
        : distinct(["undecidable-action", ...toyActionDefects(action.body)]);
    // Once per element, the element substituted for a `Hole` — which changes
    // no case, so each element contributes the body's defects, and an empty
    // collection contributes none.
    case "ForEach":
      return action.collection.length === 0 ? [] : toyActionDefects(action.body);
    // `Need` (a guard), and the two leaves `Beep` and `Hush`.
    default:
      return ["undecidable-action"];
  }
};

// ── the documents ────────────────────────────────────────────────────

const handlers = {
  "handler/minimal.json": handler("noop", []),

  "handler/read-compute-write.json": handler("orders.refresh", [
    effect(runQuery("orders", refSource("orders"), [limit(50, 0)])),
    compute(setState("status", "loaded")),
    effect(applyOps([removeNode("orders-empty")])),
    effect(emitPatch([removeNode("orders-spinner")])),
  ]),

  "handler/host-call.json": handler("invoice.settle", [
    compute(setState("pending", true)),
    effect(hostCall("payments.settle", { amount: 1250, currency: "GBP" }, "settlement")),
    effect(notify("audit", { event: "settled" })),
  ]),

  "handler/nested-call.json": handler("chained", [
    compute(chain([setState("a", 1), call("/api/inner")])),
  ]),

  "handler/value-from.json": handler("orders.pick", [
    compute(setStateFrom("chosen-id", selection("orders-grid", "id"))),
  ]),

  // ── §7.5 · one vector per defect token a DOCUMENT can exhibit ──────
  //
  // Each ISOLATES its token, so the reason set discriminates the arm and
  // not merely its grade: `relative-addressing` and `non-literal-write`
  // both grade `unknown`, and `opaque-host-call` and
  // `outbound-notification` both grade `unsafe`, so a reader that confused
  // either pair would pass a corpus pinning only `replaySafety`.

  "handler/host-call-only.json": handler("risk.check", [
    effect(hostCall("risk.score", { subject: "acct-91" }, undefined)),
  ]),

  "handler/notify-only.json": handler("audit.record", [effect(notify("audit", { event: "viewed" }))]),

  // An op addressing a position within a parent's children rather than
  // naming a node — the contrast §7.4 draws when it says "absolutely
  // addressed".
  "handler/relative-op.json": handler("orders.reorder", [
    effect(applyOps([reorderChildren("orders-list", ["ord-2", "ord-1"])])),
  ]),

  // An action arm the walk does not decide. It is well-formed and its
  // classification is `unknown` rather than a refusal: §7.4 reports what it
  // cannot decide, and rounding it either way would be a guess.
  "handler/undecidable-action.json": handler("orders.open", [compute(navigate("/orders/42"))]),

  // A read alone, classified under the `reaching` posture its vector declares
  // (§7.4): the one token a document exhibits only under a host's declaration.
  // The same bytes under the fold are `read-compute-write`'s first stage.
  "handler/staged-query.json": handler("orders.read", [effect(runQuery("orders", refSource("orders"), []))]),

  // §7.4's recursion, exercised: a chain composing a literal write AND a
  // binding-valued one. A reader taking "a chain" unconditionally — the
  // reading the clause exists to exclude — classifies this `safe`, and the
  // offending write is one level down from the stage the walk reports on,
  // which is what makes it the hard case rather than merely another one.
  "handler/chain-bound-write.json": handler("orders.stage", [
    compute(chain([setState("stage", "picking"), setStateFrom("chosen-id", selection("orders-grid", "id"))])),
  ]),

  // Format version 3 — a STATE-ONLY handler document carrying a finding: no
  // compute stage, so a composition with no dispatch axis decodes it too. An
  // absolutely-addressed op and a report, and nothing a second run would do
  // differently: the report contributes no reason, so the vector is `safe`.
  "handler/state-only-report.json": handler("orders.archive", [
    effect(applyOps([removeNode("orders-empty")])),
    effect(finding("orders.archived", "info", "")),
  ]),
};

const serverEffects = {
  "server-effect/run-query.json": runQuery("orders", refSource("orders"), [limit(50, 0)]),
  "server-effect/apply-ops.json": applyOps([removeNode("orders-empty")]),
  "server-effect/host-call.json": hostCall("payments.settle", { amount: 1250, currency: "GBP" }, "settlement"),
  "server-effect/host-call-bare.json": hostCall("risk.score", { subject: "acct-91" }, undefined),
  "server-effect/emit-patch.json": emitPatch([removeNode("orders-spinner")]),
  "server-effect/notify.json": notify("audit", { event: "settled" }),
  "server-effect/report.json": finding("orders.stale", "warning", "3 orders are older than 30 days"),

  // §2.3's ordering rule at the one position this specification leaves the key
  // set OPEN. An opaque payload's members are domain-supplied, so this is the
  // only place the rule must be applied to keys nobody enumerated in advance —
  // and these straddle the single boundary at which Ordinal and code-point
  // ordering disagree. `\u{20000}` encodes in UTF-16 as the surrogate pair
  // D840 DC00, so Ordinally it precedes `ﬀ`; by code point it would
  // follow it. This emitter gets the order for free, because `<` on JavaScript
  // strings compares UTF-16 code units — which is exactly why the corpus needs
  // a third emitter in a language where it is not free (`emit-ordinal.py`).
  "server-effect/notify-ordinal-divergence.json": notify("audit", {
    event: "settled",
    "\u{20000}": "supplementary",
    "ﬀ": "high-bmp",
  }),
};

// §5.2 — declaration order, `kind` discriminator.
const clientEffects = {
  "client-effect/navigate.json": [
    ["kind", "Navigate"],
    ["route", "/orders"],
  ],
  // §5.2's omit-at-identity rule, held by BYTES on both sides: the vector
  // above carries no `target` and means `Self`, and this one is the only
  // spelling that ever puts the member on the wire. A pair, because a single
  // vector could be reproduced by an encoder that always emits the member and
  // a single vector could be reproduced by one that never does.
  "client-effect/navigate-target.json": [
    ["kind", "Navigate"],
    ["route", "/docs/orders"],
    ["target", "Blank"],
  ],
  "client-effect/push-state.json": [
    ["kind", "PushState"],
    ["route", "/orders?page=2"],
  ],
  "client-effect/write-to-clipboard.json": [
    ["kind", "WriteToClipboard"],
    ["text", "ORD-4417"],
  ],
  "client-effect/focus.json": [
    ["kind", "Focus"],
    ["nodeId", "orders-search"],
  ],
  "client-effect/download.json": [
    ["kind", "Download"],
    ["url", "https://example.invalid/report.csv"],
    ["name", "report.csv"],
  ],
  "client-effect/read-file-body.json": [
    ["kind", "ReadFileBody"],
    ["nodeId", "upload-1"],
    ["encoding", "Text"],
  ],
  // §5.2's short-escape rule, fixed by BYTES rather than by text alone. The
  // rule was implemented in both encoders and exercised by no vector, which
  // is the shape in which a rule quietly stops holding: nothing would have
  // gone red had an encoder written a tab out numerically instead of with
  // its short escape, because the corpus never carried one to write out.
  "client-effect/control-characters.json": [
    ["kind", "WriteToClipboard"],
    ["text", "ORD-4417\tGBP 1250\r\nORD-4418\tGBP 900"],
  ],
  // Format version 2, arm seven. The only document in this corpus whose
  // discriminator is the WHOLE of it — which is exactly what makes it worth a
  // vector: an encoder that appends members it thinks helpful, and a decoder
  // that tolerates them, both pass every other client-effect vector.
  "client-effect/print.json": [["kind", "Print"]],
  // Format version 2, arm eight. Two required members in declaration order.
  // `token` addresses the confirmation inside the originating gesture; the
  // continuations are deliberately not here, and no member of this document
  // says what a yes will do.
  "client-effect/confirm.json": [
    ["kind", "Confirm"],
    ["prompt", "Settle ORD-4417 for GBP 1250?"],
    ["token", "btn-settle#0"],
  ],
};

const invocations = {
  "invocation/keyed.json": {
    $type: "Invocation",
    endpoint: "/api/settle",
    idempotencyKey: "a3f1c0e8-2b7d-4c11-9f6a-0d2e5b8c4417",
    nodeId: "btn-settle",
  },
  "invocation/unkeyed.json": {
    $type: "Invocation",
    endpoint: "/api/refresh",
    nodeId: "btn-refresh",
  },
};

const report = (o) => ({
  $type: "HandlerReport",
  committed: o.committed,
  diagnostics: o.diagnostics,
  notifications: o.notifications,
  patches: o.patches,
  performed: o.performed,
});

const outcomes = {
  // A committed run: `performed` is the plan phase's capabilities in stage
  // order, then the host calls the perform phase ran — EXECUTION order (§6.3),
  // which is why `host:` trails a capability declared after it.
  "outcome/committed.json": report({
    committed: true,
    diagnostics: [],
    notifications: [{ channel: "audit", payload: { event: "settled" } }],
    patches: [removeNode("orders-spinner")],
    performed: ["RunQuery", "Notify", "host:payments.settle"],
  }),

  // A plan-phase halt: everything is the entry state and `performed` is empty,
  // because nothing ever reached the perform phase.
  "outcome/denied.json": report({
    committed: false,
    diagnostics: [
      { $type: "Bounded", diagnostic: { $type: "UnsupportedOnBoundedPath", action: "AiTool", nodeId: "btn-settle" } },
      { $type: "Denied", denial: { $type: "GateRefused", capability: "ApplyOps" } },
    ],
    notifications: [],
    patches: [],
    performed: [],
  }),

  // The one case an uncommitted outcome reports work performed (§6.4).
  "outcome/perform-failed.json": report({
    committed: false,
    diagnostics: [
      { $type: "PerformFailed", capability: "host:payments.settle", reason: "the upstream declined the settlement" },
    ],
    notifications: [],
    patches: [],
    performed: ["host:ledger.reserve"],
  }),

  // The memberless diagnostic: it deliberately does not say which endpoint.
  "outcome/unregistered.json": report({
    committed: false,
    diagnostics: [{ $type: "HandlerUnregistered" }],
    notifications: [],
    patches: [],
    performed: [],
  }),
};

const crossLayer = {
  // The unpinned reference: `hash` is optional and its absence is the posture
  // every reference took before the member existed.
  "cross-layer/logic-tree-ref.json": {
    $type: "LogicTreeRef",
    ref: "orders-logic",
    slot: "fuaran.program/logic-tree",
  },

  // The pinned reference. The address is RECOMPUTED from the preimage §9.2
  // names — a document that governs nothing, chosen so the example cannot
  // smuggle an ungoverned shape into the text by illustration — rather than
  // written out as a constant. What the vector pins is the rendering rule and
  // the member's Ordinal position between `$type` and `ref`.
  "cross-layer/logic-tree-ref-pinned.json": {
    $type: "LogicTreeRef",
    hash: "sha256:" + sha256Hex("{}"),
    ref: "orders-logic",
    slot: "fuaran.program/logic-tree",
  },
};

// ── the toy subject (§10.7) ──────────────────────────────────────────
// The toy witness's vocabulary (§10.6) in the referenced positions. It is
// owned here, so these models are the documents' whole content rather than a
// stand-in for another specification's values.

const relabel = (target, label) => ({ $type: "Relabel", label, target });
const read = (key) => ({ $type: "Read", key });
const hole = (placeholder) => ({ $type: "Hole", placeholder });
const put = (key, value) => ({ $type: "Put", key, value });
const putFrom = (key, from) => ({ $type: "Put", from, key });
const seq = (actions) => ({ $type: "Seq", actions });
const ring = (endpoint) => ({ $type: "Ring", endpoint, targeted: false });
const need = (condition) => ({ $type: "Need", condition });
const pick = (entry, whenTrue, whenFalse) => ({ $type: "Pick", entry, whenFalse, whenTrue });
const times = (bound, body) => ({ $type: "Times", body, bound });
const parameter = (count, lo, hi) => ({ $type: "Parameter", count, hi, lo });
const forEach = (collection, placeholder, body) => ({ $type: "ForEach", body, collection, placeholder });
const beep = (volume) => ({ $type: "Beep", volume });

const toyHandlers = {
  // The empty handler again, because a toy-subject host runs none of the
  // referenced subject's vectors and would otherwise never meet it.
  "toy-handler/minimal.json": handler("toy.noop", []),

  "toy-handler/read-compute-write.json": handler("title.refresh", [
    effect(runQuery("levels", refSource("levels"), [limit(10, 0)])),
    compute(put("status", "loaded")),
    effect(applyOps([relabel("title", "Loaded")])),
    effect(emitPatch([relabel("footer", "Ready")])),
  ]),

  "toy-handler/host-call.json": handler("title.relabel", [
    compute(put("status", "relabelled")),
    effect(hostCall("audit", { note: "relabel" }, "receipt")),
    effect(notify("chimes", { event: "relabelled" })),
  ]),

  // A call nested in a sequence: inert in a stage, so the stage is as
  // re-runnable as the literal write beside it.
  "toy-handler/nested-call.json": handler("chained", [compute(seq([put("a", 1), ring("/handlers/relabel")]))]),

  "toy-handler/value-from.json": handler("title.copy", [compute(putFrom("copied", read("draft")))]),

  // §7.5 — one vector per token a toy document can exhibit, each isolating it.
  "toy-handler/host-call-only.json": handler("ledger.audit", [effect(hostCall("audit", { note: "viewed" }, undefined))]),
  "toy-handler/notify-only.json": handler("chimes.ring", [effect(notify("chimes", { event: "viewed" }))]),
  "toy-handler/undecidable-action.json": handler("bell.ring", [compute(beep(2))]),
  // Under the `reaching` posture its vector declares (§7.4).
  "toy-handler/staged-query.json": handler("levels.read", [effect(runQuery("levels", refSource("levels"), []))]),

  // §7.4's recursion, through the toy's sequence: the bound write is one
  // level below the stage the walk reports on.
  "toy-handler/seq-bound-write.json": handler("title.stage", [
    compute(seq([put("stage", "picking"), putFrom("copied", read("draft"))])),
  ]),

  // The shapes the referenced vocabulary never views an action as (§10.6).
  "toy-handler/guard.json": handler("title.guarded", [compute(need(read("ready")))]),
  "toy-handler/choose.json": handler("title.choose", [
    compute(pick(read("ready"), put("mode", "on"), ring("/handlers/relabel"))),
  ]),
  "toy-handler/repeat-literal.json": handler("bell.repeat", [compute(times(3, put("count", 1)))]),
  "toy-handler/repeat-parameter.json": handler("bell.repeat-n", [
    compute(times(parameter(read("n"), 0, 3), put("count", 1))),
  ]),
  "toy-handler/each-literal.json": handler("title.each", [
    compute(forEach(["a", "b"], "item", putFrom("last", hole("item")))),
  ]),
  "toy-handler/state-only-report.json": handler("title.archive", [
    effect(applyOps([relabel("title", "Archived")])),
    effect(finding("title.archived", "info", "the title is archived")),
  ]),
};

const toyServerEffects = {
  "toy-server-effect/run-query.json": runQuery("levels", refSource("levels"), [limit(10, 0)]),
  "toy-server-effect/apply-ops.json": applyOps([relabel("title", "Loaded")]),
  "toy-server-effect/host-call.json": hostCall("audit", { note: "relabel" }, "receipt"),
  "toy-server-effect/host-call-bare.json": hostCall("decline", {}, undefined),
  "toy-server-effect/emit-patch.json": emitPatch([relabel("footer", "Ready")]),
  "toy-server-effect/notify.json": notify("chimes", { event: "relabelled" }),
  "toy-server-effect/report.json": finding("bell.cracked", "problem", "the bell did not ring"),
  // §2.3 at the open payload position, as the referenced subject's vector
  // pins it: the rule is the encoder's, and a toy-subject host has an encoder.
  "toy-server-effect/notify-ordinal-divergence.json": notify("chimes", {
    event: "rang",
    "\u{20000}": "supplementary",
    "ﬀ": "high-bmp",
  }),
};

// §10.6 — the toy's one effect, in §5.2's envelope: `kind`, then the members
// in the emitter's order.
const toyClientEffects = {
  "toy-client-effect/sound.json": [
    ["kind", "Sound"],
    ["nodeId", "bell"],
    ["volume", 3],
  ],
};

const toyOutcomes = {
  "toy-outcome/committed.json": report({
    committed: true,
    diagnostics: [],
    notifications: [{ channel: "chimes", payload: { event: "relabelled" } }],
    patches: [relabel("title", "Relabelled")],
    performed: ["RunQuery", "Notify", "host:audit"],
  }),

  // A plan-phase halt with no `Bounded` diagnostic: the toy specifies no
  // diagnostic vocabulary for that referenced position (§10.7).
  "toy-outcome/denied.json": report({
    committed: false,
    diagnostics: [{ $type: "Denied", denial: { $type: "GateRefused", capability: "ApplyOps" } }],
    notifications: [],
    patches: [],
    performed: [],
  }),

  "toy-outcome/perform-failed.json": report({
    committed: false,
    diagnostics: [{ $type: "PerformFailed", capability: "host:decline", reason: "the host function declined" }],
    notifications: [],
    patches: [],
    performed: ["host:audit"],
  }),

  "toy-outcome/unregistered.json": report({
    committed: false,
    diagnostics: [{ $type: "HandlerUnregistered" }],
    notifications: [],
    patches: [],
    performed: [],
  }),
};

// ── argument-policy vectors (§10.11) ─────────────────────────────────
//
// Deterministically emitted as one canonical JSON document under
// `argument-policy/vectors.json` and indexed in `manifest.policyVectors`
// (apart from `manifest.vectors`, which enumerates wire-document codecs).
// JavaScript collapses `100.0` to `100` on `Number`, so exact wire number
// tokens (`100.0`, `3000000000`, `1e18`, `1e300`) ride `rawNum` and are
// validated against the strict JSON number grammar before emission.

const JSON_NUMBER_TOKEN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const rawNum = (token) => {
  if (!JSON_NUMBER_TOKEN.test(token)) throw new Error(`not a strict JSON number token: ${token}`);
  return { __rawNumber: token };
};

const encPolicy = (value) => {
  if (value === null || value === undefined) throw new Error("the wire has no null (§2.5)");
  if (typeof value === "object" && !Array.isArray(value) && typeof value.__rawNumber === "string") {
    return value.__rawNumber;
  }
  if (typeof value === "string") return str(value);
  if (typeof value === "boolean") return bool(value);
  if (typeof value === "number") return num(value);
  if (Array.isArray(value)) return "[" + value.map(encPolicy).join(",") + "]";

  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return "{" + keys.map((k) => str(k) + ":" + encPolicy(value[k])).join(",") + "}";
};

const cAllowList = (argument, permitted) => ({ argument, clause: "allowList", permitted });
const cDenyList = (argument, refused) => ({ argument, clause: "denyList", refused });
const cCeiling = (bytes) => ({ bytes, clause: "ceiling" });
const cLabel = (label) => ({ clause: "label", label });
const cAtMost = (argument, limit) => ({ argument, clause: "atMost", limit });
const cAtLeast = (argument, limit) => ({ argument, clause: "atLeast", limit });
const cRequired = (argument) => ({ argument, clause: "required" });
const cAllowPrefix = (argument, prefixes) => ({ argument, clause: "allowPrefix", prefixes });
const cPerWindow = (count, window) => ({ clause: "perWindow", count, window });
const cQuantityPerWindow = (argument, quantity, window) => ({ argument, clause: "quantityPerWindow", quantity, window });
const cDwell = (window) => ({ clause: "dwell", window });

const policyAdmit = () => ({ admitted: true });
const policyAdmitQty = (expectedQuantity) => ({ admitted: true, expectedQuantity });
const policyRefuse = (refusal) => ({ admitted: false, refusal });
const probeWindow = () => ({ mode: "probe" });
const clockWindow = (now, counter) => ({ counter, mode: "clock", now });
const pair = (argument, value) => ({ argument, value });

const buildArgumentPolicyVectors = () => {
  const rows = [];
  const addArgs = (id, capability, clauses, args, outcome, window) =>
    rows.push({ args, capability, clauses, id, outcome, window });
  const addPairs = (id, capability, clauses, pairs, outcome, window) =>
    rows.push({ capability, clauses, id, outcome, pairs, window });

  // 1. AtMost & canonical decimal integer reading (integerOf).
  const five = [cAtMost("n", 5)];
  for (const [suffix, value, ok] of [
    ["int-5-at-limit", 5, true],
    ["int-6-over-limit", 6, false],
    ["int-neg-3-admits", -3, true],
    ["str-5-admits", "5", true],
    ["str-0-admits", "0", true],
    ["str-neg-2-admits", "-2", true],
    ["str-leading-zero-05", "05", false],
    ["str-decimal-5-dot-0", "5.0", false],
    ["str-leading-space", " 5", false],
    ["str-negative-zero", "-0", false],
    ["str-plus-sign", "+5", false],
    ["str-word-five", "five", false],
    ["str-empty", "", false],
    ["str-bare-minus", "-", false],
    ["str-18-digits-over-limit", "999999999999999999", false],
    ["str-19-digits", "9999999999999999999", false],
  ]) {
    addArgs(
      `at-most-${suffix}`,
      "host:heat",
      five,
      { n: value },
      ok ? policyAdmit() : policyRefuse("argument-not-allowed:n"),
    );
  }
  addArgs("at-most-other-arg-vacuous", "host:heat", five, { other: 100 }, policyAdmit());
  addArgs("at-most-empty-args-vacuous", "host:heat", five, {}, policyAdmit());
  addArgs("at-most-count-90-admits", "host:heat", [cAtMost("count", 90)], { count: 90 }, policyAdmit());
  addArgs(
    "at-most-count-91-refuses",
    "host:heat",
    [cAtMost("count", 90)],
    { count: 91 },
    policyRefuse("argument-not-allowed:count"),
  );

  // 2. AtLeast & inclusive range.
  const floorOne = [cAtLeast("n", 1)];
  for (const [suffix, value, ok] of [
    ["int-1-at-floor", 1, true],
    ["int-90-above-floor", 90, true],
    ["int-0-below-floor", 0, false],
    ["int-neg-1-below-floor", -1, false],
    ["str-1-at-floor", "1", true],
    ["str-0-below-floor", "0", false],
    ["str-18-digits-admits", "999999999999999999", true],
    ["str-neg-18-digits-below-floor", "-999999999999999999", false],
    ["str-19-digits-1e18-refuses", "1000000000000000000", false],
    ["str-leading-zero-01", "01", false],
    ["str-leading-zero-05", "05", false],
    ["str-decimal-5-dot-0", "5.0", false],
    ["str-leading-space", " 5", false],
    ["str-plus-sign", "+5", false],
    ["str-negative-zero", "-0", false],
    ["str-word-five", "five", false],
    ["str-19-digits-nines", "9999999999999999999", false],
  ]) {
    addArgs(
      `at-least-${suffix}`,
      "host:heat",
      floorOne,
      { n: value },
      ok ? policyAdmit() : policyRefuse("argument-not-allowed:n"),
    );
  }
  addArgs("at-least-empty-args-vacuous", "host:heat", floorOne, {}, policyAdmit());
  addArgs("at-least-other-arg-vacuous", "host:heat", floorOne, { other: 0 }, policyAdmit());

  const range2To4 = [cAtLeast("n", 2), cAtMost("n", 4)];
  for (const [n, ok] of [
    [1, false],
    [2, true],
    [3, true],
    [4, true],
    [5, false],
  ]) {
    addArgs(
      `range-2-to-4-value-${n}`,
      "host:heat",
      range2To4,
      { n },
      ok ? policyAdmit() : policyRefuse("argument-not-allowed:n"),
    );
  }

  // 3. JSON number shapes (32-bit, >32-bit whole integers, whole floats, 19-digit exponent).
  const hundred = [cAtMost("n", 100)];
  for (const [suffix, token, ok] of [
    ["float-100000-over", "100000.0", false],
    ["int64-3e9-over", "3000000000", false],
    ["float-3e9-over", "3000000000.0", false],
    ["int64-neg-3e9-admits", "-3000000000", true],
    ["float-neg-3e9-admits", "-3000000000.0", true],
    ["float-100-admits", "100.0", true],
    ["float-101-over", "101.0", false],
    ["exp-1e18-19-digits-refuses", "1e18", false],
  ]) {
    addArgs(
      `number-shape-${suffix}`,
      "host:heat",
      hundred,
      { n: rawNum(token) },
      ok ? policyAdmit() : policyRefuse("argument-not-allowed:n"),
    );
  }
  const allowOne = [cAllowList("n", ["1"])];
  addArgs("allow-list-int-1-admits", "host:heat", allowOne, { n: 1 }, policyAdmit());
  addArgs("allow-list-float-1-admits", "host:heat", allowOne, { n: rawNum("1.0") }, policyAdmit());
  addArgs("allow-list-int-2-refuses", "host:heat", allowOne, { n: 2 }, policyRefuse("argument-not-allowed:n"));

  // 4. Uncheckable JSON shapes refused as argument-type-unexpected across all seven argument-naming clauses.
  const uncheckableShapes = [
    ["empty-obj", {}],
    ["nested-obj", { n: 1 }],
    ["bool-true", true],
    ["bool-false", false],
    ["empty-arr", []],
    ["int-arr", [1000]],
    ["frac-pos", rawNum("1.5")],
    ["frac-neg", rawNum("-0.5")],
    ["huge-pos-1e300", rawNum("1e300")],
    ["huge-neg-1e300", rawNum("-1e300")],
  ];
  const namedClauses = [
    ["at-most", [cAtMost("n", 100)], undefined],
    ["at-least", [cAtLeast("n", 0)], undefined],
    ["allow-list", [cAllowList("n", ["1", "true", "{}"])], undefined],
    ["deny-list", [cDenyList("n", ["admin"])], undefined],
    ["allow-prefix", [cAllowPrefix("n", ["safe/"])], undefined],
    ["required", [cRequired("n")], undefined],
    ["quantity-per-window", [cQuantityPerWindow("n", 100, 3600)], probeWindow()],
  ];
  for (const [clauseTag, clauses, win] of namedClauses) {
    for (const [shapeTag, value] of uncheckableShapes) {
      addArgs(
        `uncheckable-${clauseTag}-${shapeTag}`,
        "host:heat",
        clauses,
        { n: value },
        policyRefuse("argument-type-unexpected:n"),
        win,
      );
    }
  }
  const denyAdmin = [cDenyList("role", ["admin"])];
  addArgs(
    "deny-list-wrapped-in-array",
    "host:heat",
    denyAdmin,
    { role: ["admin"] },
    policyRefuse("argument-type-unexpected:role"),
  );
  addArgs(
    "deny-list-wrapped-in-object",
    "host:heat",
    denyAdmin,
    { role: { role: "admin" } },
    policyRefuse("argument-type-unexpected:role"),
  );
  addArgs(
    "uncheckable-on-unconstrained-args-admits",
    "host:heat",
    [cAtMost("n", 5), cCeiling(1000)],
    { flag: true, meta: { k: "v" }, n: 3, ratio: rawNum("0.5") },
    policyAdmit(),
  );

  // 5. Required & composition with AtLeast.
  const reqMinutes = [cRequired("minutes")];
  addArgs("required-absent-empty", "host:heat", reqMinutes, {}, policyRefuse("argument-required:minutes"));
  addArgs(
    "required-absent-other-arg",
    "host:heat",
    reqMinutes,
    { other: 5 },
    policyRefuse("argument-required:minutes"),
  );
  addArgs("required-present-zero", "host:heat", reqMinutes, { minutes: 0 }, policyAdmit());
  addArgs("required-present-negative", "host:heat", reqMinutes, { minutes: -5 }, policyAdmit());
  addArgs("required-present-non-int-string", "host:heat", reqMinutes, { minutes: "five" }, policyAdmit());
  addArgs("required-present-whole-float", "host:heat", [cRequired("flag")], { flag: rawNum("2.0") }, policyAdmit());

  const heater = [cRequired("minutes"), cAtLeast("minutes", 1)];
  addArgs("required-and-floor-absent", "host:heat", heater, {}, policyRefuse("argument-required:minutes"));
  addArgs("required-and-floor-zero", "host:heat", heater, { minutes: 0 }, policyRefuse("argument-not-allowed:minutes"));
  addArgs(
    "required-and-floor-non-integer",
    "host:heat",
    heater,
    { minutes: "ten" },
    policyRefuse("argument-not-allowed:minutes"),
  );
  addArgs("required-and-floor-at-floor", "host:heat", heater, { minutes: 1 }, policyAdmit());
  addArgs("required-and-floor-above-floor", "host:heat", heater, { minutes: 30 }, policyAdmit());

  const counted = [cRequired("count"), cAtLeast("count", 2)];
  addArgs("required-count-absent", "ApplyOps", counted, {}, policyRefuse("argument-required:count"));
  addArgs("required-count-below-floor", "ApplyOps", counted, { count: 1 }, policyRefuse("argument-not-allowed:count"));
  addArgs("required-count-at-floor", "ApplyOps", counted, { count: 2 }, policyAdmit());

  // 6. AllowList, DenyList, Ceiling, Label, empty policy, and declaration order.
  const allowAB = cAllowList("target", ["a", "b"]);
  const denyB = cDenyList("target", ["b"]);
  for (const [orderTag, clauses] of [
    ["allow-then-deny", [allowAB, denyB]],
    ["deny-then-allow", [denyB, allowAB]],
  ]) {
    addArgs(`list-lock-${orderTag}-admits-a`, "host:heat", clauses, { target: "a" }, policyAdmit());
    addArgs(
      `list-lock-${orderTag}-refuses-b-on-both`,
      "host:heat",
      clauses,
      { target: "b" },
      policyRefuse("argument-not-allowed:target"),
    );
    addArgs(
      `list-lock-${orderTag}-refuses-c-on-neither`,
      "host:heat",
      clauses,
      { target: "c" },
      policyRefuse("argument-not-allowed:target"),
    );
    addArgs(`list-lock-${orderTag}-vacuous-absent`, "host:heat", clauses, {}, policyAdmit());
  }
  addArgs(
    "allow-list-empty-refuses-present",
    "host:heat",
    [cAllowList("target", [])],
    { target: "a" },
    policyRefuse("argument-not-allowed:target"),
  );
  addArgs("allow-list-empty-vacuous-absent", "host:heat", [cAllowList("target", [])], {}, policyAdmit());
  addArgs("deny-list-empty-admits-present", "host:heat", [cDenyList("target", [])], { target: "a" }, policyAdmit());

  // Canonical `{"target":"b"}` is 14 UTF-8 bytes.
  addArgs("ceiling-at-limit-admits", "host:heat", [cCeiling(14)], { target: "b" }, policyAdmit());
  addArgs("ceiling-over-limit-refuses", "host:heat", [cCeiling(13)], { target: "b" }, policyRefuse("payload-over-ceiling:13"));
  addArgs(
    "order-ceiling-before-deny-list",
    "host:heat",
    [cCeiling(13), denyB],
    { target: "b" },
    policyRefuse("payload-over-ceiling:13"),
  );
  addArgs(
    "order-deny-list-before-ceiling",
    "host:heat",
    [denyB, cCeiling(13)],
    { target: "b" },
    policyRefuse("argument-not-allowed:target"),
  );
  addArgs("label-decides-nothing", "host:heat", [cLabel("egress")], { flag: true, n: "anything" }, policyAdmit());
  addArgs("empty-clauses-admit-everything", "host:heat", [], { flag: true, n: "anything" }, policyAdmit());

  // 7. AllowPrefix / underPrefix (D80 + NUL and empty segments).
  const prefixCases = [
    ["slash-child", "archive/", "archive/x", true],
    ["slash-nested", "archive/", "archive/2026/x.md", true],
    ["slash-exact-dir", "archive/", "archive/", true],
    ["bare-child", "archive", "archive/x", true],
    ["bare-exact", "archive", "archive", true],
    ["slash-bare-value-refused", "archive/", "archive", false],
    ["slash-sibling-hyphen", "archive/", "archive-old/x", false],
    ["bare-sibling-hyphen", "archive", "archive-old/x", false],
    ["bare-sibling-concat", "archive", "archivex", false],
    ["dotdot-escape-child", "archive/", "archive/../secrets/x", false],
    ["dotdot-escape-deep", "archive/", "archive/x/../../secrets", false],
    ["dotdot-at-tail", "archive/", "archive/..", false],
    ["dotdot-backslash", "archive/", "archive/x\\..\\..\\secrets", false],
    ["dotdot-prefix-segment-admitted", "archive/", "archive/..x/y", true],
    ["case-mismatch-ordinal", "archive/", "Archive/x", false],
    ["leading-slash-mismatch", "archive/", "/archive/x", false],
    ["empty-prefix-nonempty-value", "", "archive/x", false],
    ["empty-prefix-empty-value", "", "", false],
    ["empty-seg-and-dotdot", "/safe/", "/safe//../secret", false],
    ["empty-seg-after-prefix", "/safe/", "/safe//secret", false],
    ["empty-seg-leading-double-slash", "/safe/", "//safe/x", false],
    ["empty-seg-mid-double-slash", "/safe/", "/safe/x//y", false],
    ["empty-seg-mid-double-backslash", "/safe/", "/safe/x\\\\y", false],
    ["empty-seg-slash-backslash", "/safe/", "/safe/x/\\y", false],
    ["empty-seg-backslash-slash", "/safe/", "/safe/x\\/y", false],
    ["empty-seg-bare-prefix-double-slash", "/safe", "/safe//x", false],
    ["nul-at-tail", "/safe/", "/safe/x\u0000", false],
    ["nul-before-dotdot", "/safe/", "/safe/x\u0000/../../secret", false],
    ["nul-immediately-after-prefix", "/safe/", "/safe/\u0000", false],
    ["nul-before-extension", "/safe/", "/safe/x\u0000.txt", false],
    ["safe-dotdot-escape", "/safe/", "/safe/../x", false],
    ["safe-outside-prefix", "/safe/", "/other/x", false],
    ["safe-trailing-single-slash-admitted", "/safe/", "/safe/x/", true],
    ["safe-nested-admitted", "/safe/", "/safe/x/y", true],
    ["safe-file-admitted", "/safe/", "/safe/x.md", true],
    ["root-prefix-child-admitted", "/", "/x", true],
    ["root-prefix-root-admitted", "/", "/", true],
  ];
  for (const [tag, prefix, value, ok] of prefixCases) {
    addArgs(
      `allow-prefix-${tag}`,
      "host:store",
      [cAllowPrefix("path", [prefix])],
      { path: value },
      ok ? policyAdmit() : policyRefuse("argument-not-allowed:path"),
    );
  }
  addArgs("allow-prefix-absent-empty", "host:store", [cAllowPrefix("path", ["/safe/"])], {}, policyAdmit());
  addArgs(
    "allow-prefix-absent-other-arg",
    "host:store",
    [cAllowPrefix("path", ["/safe/"])],
    { other: "/secrets/x" },
    policyAdmit(),
  );
  addPairs(
    "allow-prefix-multi-prefix-all-match",
    "host:store",
    [cAllowPrefix("path", ["archive/", "inbox/"])],
    [pair("path", "inbox/a"), pair("path", "archive/b")],
    policyAdmit(),
  );
  addPairs(
    "allow-prefix-multi-pair-one-outside-refuses",
    "host:store",
    [cAllowPrefix("path", ["archive/", "inbox/"])],
    [pair("path", "inbox/a"), pair("path", "secrets/b")],
    policyRefuse("argument-not-allowed:path"),
  );
  addArgs(
    "allow-prefix-empty-list-refuses-present",
    "host:store",
    [cAllowPrefix("path", [])],
    { path: "/safe/x" },
    policyRefuse("argument-not-allowed:path"),
  );
  addArgs("allow-prefix-empty-list-vacuous-absent", "host:store", [cAllowPrefix("path", [])], {}, policyAdmit());

  // 8. Windowed validation, quantity summing, int64 saturation, and fixed-window precedence.
  addArgs("window-no-clock-refused", "host:heat", [cPerWindow(3, 60)], {}, policyRefuse("limit-unjudgeable:no-clock"));
  addArgs(
    "window-per-window-zero-unjudgeable",
    "host:heat",
    [cPerWindow(1, 0)],
    {},
    policyRefuse("limit-unjudgeable:window-not-positive"),
    probeWindow(),
  );
  addArgs(
    "window-quantity-negative-window-unjudgeable",
    "host:heat",
    [cQuantityPerWindow("m", 1, -1)],
    {},
    policyRefuse("limit-unjudgeable:window-not-positive"),
    probeWindow(),
  );
  addArgs(
    "window-dwell-zero-unjudgeable",
    "host:heat",
    [cDwell(0)],
    {},
    policyRefuse("limit-unjudgeable:window-not-positive"),
    probeWindow(),
  );
  addArgs(
    "window-stateless-refusal-precedes-limiter",
    "host:heat",
    [cPerWindow(2, 60), cRequired("minutes")],
    {},
    policyRefuse("argument-required:minutes"),
    probeWindow(),
  );

  const qtyKwh = [cQuantityPerWindow("kwh", 100, 3600)];
  for (const [tag, bad] of [
    ["negative", "-1"],
    ["leading-zero", "05"],
    ["non-digit", "x"],
  ]) {
    addPairs(
      `quantity-invalid-${tag}`,
      "host:heat",
      qtyKwh,
      [pair("kwh", bad)],
      policyRefuse("argument-not-allowed:kwh"),
      probeWindow(),
    );
  }
  addPairs(
    "quantity-sum-pairs-probe",
    "host:heat",
    [cQuantityPerWindow("kwh", 100, 3600), cPerWindow(2, 60)],
    [pair("kwh", "4"), pair("kwh", "6")],
    policyAdmitQty("10"),
    probeWindow(),
  );
  addArgs(
    "quantity-whole-float-3e9-probe",
    "host:heat",
    qtyKwh,
    { kwh: rawNum("3e9") },
    policyAdmitQty("3000000000"),
    probeWindow(),
  );
  addArgs("quantity-absent-zero-probe", "host:heat", qtyKwh, {}, policyAdmitQty("0"), probeWindow());

  const ten18Digit = Array.from({ length: 10 }, () => pair("kwh", "999999999999999999"));
  addPairs(
    "quantity-saturates-at-int64-max-probe",
    "host:heat",
    qtyKwh,
    ten18Digit,
    policyAdmitQty("9223372036854775807"),
    probeWindow(),
  );
  addPairs(
    "quantity-saturated-sum-refused-under-clock",
    "host:heat",
    qtyKwh,
    ten18Digit,
    policyRefuse("quantity-over-window:kwh:100/3600"),
    clockWindow("0", { count: 0, quantity: "0", quantitySince: "0", since: "0" }),
  );

  // Fixed-window counter decisions.
  addArgs(
    "window-count-at-cap-refuses",
    "host:heat",
    [cPerWindow(2, 10)],
    {},
    policyRefuse("admissions-over-window:2/10"),
    clockWindow("109", { count: 2, last: "105", quantity: "0", quantitySince: "0", since: "100" }),
  );
  addArgs(
    "window-count-rolls-over-at-boundary",
    "host:heat",
    [cPerWindow(2, 10)],
    {},
    policyAdmit(),
    clockWindow("110", { count: 2, last: "105", quantity: "0", quantitySince: "0", since: "100" }),
  );
  addArgs(
    "window-count-zero-admits-nothing",
    "host:heat",
    [cPerWindow(0, 10)],
    {},
    policyRefuse("admissions-over-window:0/10"),
    clockWindow("0", { count: 0, quantity: "0", quantitySince: "0", since: "0" }),
  );
  addArgs(
    "window-quantity-over-cap-refuses",
    "host:heat",
    [cQuantityPerWindow("minutes", 90, 3600)],
    { minutes: 1 },
    policyRefuse("quantity-over-window:minutes:90/3600"),
    clockWindow("20", { count: 2, last: "10", quantity: "90", quantitySince: "0", since: "0" }),
  );
  addArgs(
    "window-quantity-rolls-over-at-boundary",
    "host:heat",
    [cQuantityPerWindow("minutes", 90, 3600)],
    { minutes: 90 },
    policyAdmit(),
    clockWindow("3600", { count: 2, last: "10", quantity: "90", quantitySince: "0", since: "0" }),
  );
  addArgs(
    "window-dwell-inside-refuses",
    "host:heat",
    [cDwell(30)],
    {},
    policyRefuse("within-dwell:30"),
    clockWindow("29", { count: 1, last: "0", quantity: "0", quantitySince: "0", since: "0" }),
  );
  addArgs(
    "window-dwell-at-boundary-admits",
    "host:heat",
    [cDwell(30)],
    {},
    policyAdmit(),
    clockWindow("30", { count: 1, last: "0", quantity: "0", quantitySince: "0", since: "0" }),
  );
  addArgs(
    "window-backwards-clock-reads-inside",
    "host:heat",
    [cPerWindow(1, 10), cDwell(5)],
    {},
    policyRefuse("within-dwell:5"),
    clockWindow("50", { count: 1, last: "100", quantity: "0", quantitySince: "0", since: "100" }),
  );

  const allThreeWindowed = [cPerWindow(1, 100), cQuantityPerWindow("m", 5, 100), cDwell(50)];
  addArgs(
    "window-precedence-dwell-first",
    "host:heat",
    allThreeWindowed,
    { m: 1 },
    policyRefuse("within-dwell:50"),
    clockWindow("10", { count: 1, last: "0", quantity: "5", quantitySince: "0", since: "0" }),
  );
  addArgs(
    "window-precedence-count-second",
    "host:heat",
    allThreeWindowed,
    { m: 1 },
    policyRefuse("admissions-over-window:1/100"),
    clockWindow("60", { count: 1, last: "0", quantity: "5", quantitySince: "0", since: "0" }),
  );
  addArgs(
    "window-precedence-quantity-third",
    "host:heat",
    allThreeWindowed,
    { m: 1 },
    policyRefuse("quantity-over-window:m:5/100"),
    clockWindow("60", { count: 0, last: "0", quantity: "5", quantitySince: "0", since: "0" }),
  );

  const ids = new Set();
  for (const row of rows) {
    if (ids.has(row.id)) throw new Error(`duplicate argument-policy vector id: ${row.id}`);
    ids.add(row.id);
  }
  return rows;
};

const POLICY_VECTORS_FILE = "argument-policy/vectors.json";

// ── assembly ─────────────────────────────────────────────────────────

const documents = () => {
  const out = {};
  for (const [file, model] of Object.entries(handlers)) out[file] = enc(model);
  for (const [file, model] of Object.entries(serverEffects)) out[file] = enc(model);
  for (const [file, pairs] of Object.entries(clientEffects)) out[file] = encDeclared(pairs);
  for (const [file, model] of Object.entries(invocations)) out[file] = enc(model);
  for (const [file, model] of Object.entries(outcomes)) out[file] = enc(model);
  for (const [file, model] of Object.entries(crossLayer)) out[file] = enc(model);
  for (const [file, model] of Object.entries(toyHandlers)) out[file] = enc(model);
  for (const [file, model] of Object.entries(toyServerEffects)) out[file] = enc(model);
  for (const [file, pairs] of Object.entries(toyClientEffects)) out[file] = encDeclared(pairs);
  for (const [file, model] of Object.entries(toyOutcomes)) out[file] = enc(model);
  return out;
};

const write = process.argv.includes("--write");
const manifestPath = join(here, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const emitted = documents();

// A machine-readable dump, so the second emitter can be byte-compared against
// this one without either script importing the other. It prints and exits, and
// changes nothing about what is emitted.
if (process.argv.includes("--emit-json")) {
  process.stdout.write(JSON.stringify(emitted));
  process.exit(0);
}

let failures = 0;
let checked = 0;

for (const [file, document] of Object.entries(emitted)) {
  const path = join(here, file);

  if (write) {
    writeFileSync(path, document, "utf8");
    continue;
  }

  const committed = readFileSync(path, "utf8");
  checked += 1;

  if (committed !== document) {
    failures += 1;
    console.error(`FAIL ${file}`);
    console.error(`  committed: ${committed}`);
    console.error(`  emitted  : ${document}`);
  } else {
    console.log(`ok   ${file}`);
  }
}

// The digests the manifest records must be reproducible from THIS emitter's
// bytes, otherwise the corpus and its own index disagree.
for (const [file, document] of Object.entries(emitted)) {
  const entry = manifest.vectors.find((v) => v.file === file);
  if (!entry) {
    failures += 1;
    console.error(`FAIL ${file} is enumerated by no vector`);
    continue;
  }
  if (write) {
    entry.sha256 = sha256Hex(document);
  } else if (sha256Hex(document) !== entry.sha256) {
    failures += 1;
    console.error(`FAIL ${file} digest ${sha256Hex(document)} != manifest ${entry.sha256}`);
  }
}

// §7.4 / §7.5 — every handler vector's declared classification AND its
// reasons, both recomputed from the model. A derived value nobody re-derives
// is a constant with a longer name.
//
// The reasons are the finer of the two and are checked separately rather than
// folded into the verdict: two defects of one grade produce one verdict, so a
// comparison that stopped at the value would accept a walk that had confused
// them.
const reasonsText = (reasons) => reasons.map((r) => `${r.stage}:${r.defect}`).join(",") || "(none)";

// Each subject's handlers through that subject's own action walk: a toy
// handler classified by the referenced subject's walk would read every toy
// case as undecidable and get most of them wrong.
const classified = [
  ...Object.entries(handlers).map(([file, model]) => [file, model, actionDefects]),
  ...Object.entries(toyHandlers).map(([file, model]) => [file, model, toyActionDefects]),
];

for (const [file, model, walk] of classified) {
  const entry = manifest.vectors.find((v) => v.file === file);
  if (!entry) continue;
  // The host posture is an INPUT the vector declares, not a derived value: it
  // is read, never written.
  const recomputed = replaySafety(model, walk, entry.queryEvaluator);
  const reasons = replayReasons(model, walk, entry.queryEvaluator);
  if (write) {
    entry.replaySafety = recomputed;
    entry.replayReasons = reasons;
    continue;
  }
  if (entry.replaySafety !== recomputed) {
    failures += 1;
    console.error(`FAIL ${file} replaySafety ${recomputed} != manifest ${entry.replaySafety}`);
  } else {
    console.log(`ok   ${file} replaySafety=${recomputed}`);
  }

  const declared = entry.replayReasons;
  if (!Array.isArray(declared)) {
    failures += 1;
    console.error(`FAIL ${file} replayReasons is absent; a handler round-trip vector declares them (§7.5)`);
  } else if (reasonsText(declared) !== reasonsText(reasons)) {
    failures += 1;
    console.error(`FAIL ${file} replayReasons ${reasonsText(reasons)} != manifest ${reasonsText(declared)}`);
  } else {
    console.log(`ok   ${file} replayReasons=${reasonsText(reasons)}`);
  }
}

// §10.11 — the shared argument-policy vector family (`argument-policy/vectors.json`),
// deterministically emitted here and indexed in `manifest.policyVectors`.
const policyRows = buildArgumentPolicyVectors();
const policyDocument = encPolicy({
  family: "argument-policy",
  specification: "program-wire",
  vectors: policyRows,
});
const policyPath = join(here, POLICY_VECTORS_FILE);
const policyEntry = (manifest.policyVectors ?? []).find((v) => v.file === POLICY_VECTORS_FILE);

if (write) {
  mkdirSync(dirname(policyPath), { recursive: true });
  writeFileSync(policyPath, policyDocument, "utf8");
  if (!policyEntry) {
    throw new Error(`${POLICY_VECTORS_FILE} has no manifest.policyVectors entry`);
  }
  policyEntry.sha256 = sha256Hex(policyDocument);
  policyEntry.count = policyRows.length;
} else {
  let committedPolicy = null;
  try {
    committedPolicy = readFileSync(policyPath, "utf8");
  } catch {
    failures += 1;
    console.error(`FAIL ${POLICY_VECTORS_FILE} is missing`);
  }
  if (committedPolicy !== null) {
    checked += 1;
    if (committedPolicy !== policyDocument) {
      failures += 1;
      console.error(`FAIL ${POLICY_VECTORS_FILE}`);
      console.error(`  committed: ${committedPolicy.slice(0, 200)}`);
      console.error(`  emitted  : ${policyDocument.slice(0, 200)}`);
    } else {
      console.log(`ok   ${POLICY_VECTORS_FILE} (${policyRows.length} vectors)`);
    }
  }
  if (!Array.isArray(manifest.policyFamilies) || !manifest.policyFamilies.includes("argument-policy")) {
    failures += 1;
    console.error(`FAIL manifest.policyFamilies does not declare "argument-policy"`);
  }
  if (!policyEntry) {
    failures += 1;
    console.error(`FAIL ${POLICY_VECTORS_FILE} is enumerated by no policyVectors entry`);
  } else {
    if (sha256Hex(policyDocument) !== policyEntry.sha256) {
      failures += 1;
      console.error(`FAIL ${POLICY_VECTORS_FILE} digest ${sha256Hex(policyDocument)} != manifest ${policyEntry.sha256}`);
    }
    if (policyEntry.count !== policyRows.length) {
      failures += 1;
      console.error(`FAIL ${POLICY_VECTORS_FILE} count ${policyRows.length} != manifest ${policyEntry.count}`);
    }
  }
}

if (write) {
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  console.log(
    `wrote ${Object.keys(emitted).length} wire documents + ${POLICY_VECTORS_FILE} (${policyRows.length} vectors) and refreshed the manifest's derived fields`,
  );
} else if (failures > 0) {
  console.error(`\n${failures} divergence(s) between the two emitters — that is a specification bug.`);
  process.exit(1);
} else if (checked === 0) {
  console.error("no documents were checked");
  process.exit(1);
} else {
  console.log(`\n${checked} documents reproduced byte-identically by the resident emitter.`);
}
