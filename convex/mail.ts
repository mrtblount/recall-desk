import { v } from "convex/values";
import { env, internalAction } from "./_generated/server";

const API_BASE = "https://api.agentmail.to/v0";

/**
 * Third-party sends (claim emails to manufacturers) check the
 * ALLOWED_RECIPIENTS env allowlist — comma-separated exact addresses plus
 * `@domain` suffix entries — which contains only Tony-controlled addresses.
 * Only Tony widens it, by changing the env var himself. Never bypass or
 * weaken this to make a test pass.
 *
 * Since 2026-09-22 (Tony's decision: open sign-ups, capped at SIGNUP_CAP
 * accounts) mail addressed to the account's OWN address — sign-in codes and
 * recall alerts — is not allowlisted: the recipient asked for it.
 */
/** Exactly one bare address: no display name, no list, no whitespace. */
const SINGLE_ADDRESS_RE = /^[^\s@,;:<>()"'\\]+@[^\s@,;:<>()"'\\]+\.[^\s@,;:<>()"'\\]+$/;

export function isAllowedRecipient(email: string): boolean {
  const raw = env.ALLOWED_RECIPIENTS ?? "";
  const normalized = email.trim().toLowerCase();
  // An @domain entry is matched by suffix, so "stranger@evil.example,
  // x@allowed.example" must never count as an allowed.example address:
  // anything that is not one plain address is refused outright.
  if (!SINGLE_ADDRESS_RE.test(normalized)) return false;
  // A plus-alias of an allowed address is the same mailbox — canonicalize so
  // recalldesk+test@… matches an exact recalldesk@… entry.
  const canonical = normalized.replace(/\+[^@]*@/, "@");
  const entries: string[] = raw
    .split(",")
    .map((e: string) => e.trim().toLowerCase())
    .filter((e: string) => e.length > 0);
  return entries.some((entry: string) =>
    entry.startsWith("@")
      ? normalized.endsWith(entry)
      : normalized === entry || canonical === entry,
  );
}

/** The guard itself: throws unless the recipient is on the allowlist.
 * isAllowedRecipient above is the same test without the throw, so the desk
 * can tell a user up front that a claim goes out from their own email. */
export function assertAllowedRecipient(email: string): void {
  const allowed = isAllowedRecipient(email);
  if (!allowed) {
    throw new Error(
      `recipient not on ALLOWED_RECIPIENTS allowlist: sends are restricted during the hackathon`,
    );
  }
}

function authHeaders(): Record<string, string> {
  const apiKey = env.AGENTMAIL_API_KEY;
  if (!apiKey) throw new Error("AGENTMAIL_API_KEY is not set");
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
}

/**
 * Create (idempotently, via client_id) the ONE shared receipts inbox that
 * serves every user through plus-address aliases. Run once per AgentMail
 * account; both deployments then reference the same inbox via env.
 */
export const provisionSharedInbox = internalAction({
  args: {
    username: v.string(),
    clientId: v.string(),
    displayName: v.optional(v.string()),
  },
  returns: v.object({ inboxId: v.string(), email: v.string() }),
  handler: async (_ctx, args) => {
    const res = await fetch(`${API_BASE}/inboxes`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        username: args.username,
        display_name: args.displayName ?? "Recall Desk",
        // client_id is the idempotency key — must be unique per inbox.
        client_id: args.clientId,
      }),
    });
    if (!res.ok) {
      throw new Error(`AgentMail create inbox failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as { inbox_id: string; email: string };
    console.log(`provisioned inbox ${json.inbox_id}`);
    return { inboxId: json.inbox_id, email: json.email };
  },
});

type SendArgs = {
  inboxId: string;
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
};

/** Allowlist-guarded send for THIRD-PARTY recipients (claims to
 * manufacturers). Every outbound path that is not to the account owner
 * goes through here. */
export async function sendGuarded(args: SendArgs): Promise<{ messageId: string; threadId: string }> {
  assertAllowedRecipient(args.to);
  return rawSend(args);
}

/** Send to the signed-in account's own address (sign-in codes, recall
 * alerts). Open to any address by design — never use this for a recipient
 * the user typed in. */
export async function sendToAccountOwner(args: SendArgs): Promise<{ messageId: string; threadId: string }> {
  return rawSend(args);
}

async function rawSend(args: SendArgs): Promise<{ messageId: string; threadId: string }> {
  const res = await fetch(
    `${API_BASE}/inboxes/${encodeURIComponent(args.inboxId)}/messages/send`,
    {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        to: [args.to],
        subject: args.subject,
        text: args.text,
        ...(args.replyTo !== undefined ? { reply_to: args.replyTo } : {}),
      }),
    },
  );
  if (!res.ok) {
    throw new Error(`AgentMail send failed (${res.status}): ${await res.text()}`);
  }
  const json = (await res.json()) as { message_id: string; thread_id: string };
  return { messageId: json.message_id, threadId: json.thread_id };
}

/** Allowlist-guarded test send (smoke tests only). */
export const sendTest = internalAction({
  args: {
    inboxId: v.string(),
    to: v.string(),
    subject: v.string(),
    text: v.string(),
  },
  returns: v.object({ messageId: v.string(), threadId: v.string() }),
  handler: async (_ctx, args) => await sendGuarded(args),
});

/** Peek at recent inbox messages (metadata only) for smoke verification. */
export const peekMessages = internalAction({
  args: {
    inboxId: v.string(),
    toFilter: v.optional(v.string()),
    subjectFilter: v.optional(v.string()),
  },
  returns: v.array(
    v.object({
      from: v.string(),
      to: v.array(v.string()),
      subject: v.union(v.string(), v.null()),
      preview: v.union(v.string(), v.null()),
      timestamp: v.string(),
    }),
  ),
  handler: async (_ctx, args) => {
    const params = new URLSearchParams({ limit: "10" });
    if (args.toFilter) params.append("to", args.toFilter);
    if (args.subjectFilter) params.append("subject", args.subjectFilter);
    const res = await fetch(
      `${API_BASE}/inboxes/${encodeURIComponent(args.inboxId)}/messages?${params}`,
      { headers: authHeaders() },
    );
    if (!res.ok) {
      throw new Error(`AgentMail list failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as {
      messages?: Array<{
        from: string;
        to: string[];
        subject?: string;
        preview?: string;
        timestamp: string;
      }>;
    };
    return (json.messages ?? []).map((m) => ({
      from: m.from,
      to: m.to,
      subject: m.subject ?? null,
      preview: m.preview ?? null,
      timestamp: m.timestamp,
    }));
  },
});

/** Register (idempotently via client_id) the inbound webhook for one
 * deployment; returns the signing secret to be stored in env. */
export const registerWebhook = internalAction({
  args: { url: v.string(), clientId: v.string() },
  returns: v.object({ webhookId: v.string(), secret: v.string() }),
  handler: async (_ctx, args) => {
    const res = await fetch(`${API_BASE}/webhooks`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        url: args.url,
        client_id: args.clientId,
        event_types: [
          "message.received",
          "message.sent",
          "message.delivered",
          "message.bounced",
          "message.complained",
          "message.rejected",
        ],
      }),
    });
    if (!res.ok) {
      throw new Error(`AgentMail create webhook failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as { webhook_id: string; secret: string };
    return { webhookId: json.webhook_id, secret: json.secret };
  },
});
