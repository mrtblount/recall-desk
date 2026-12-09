import { expect, test } from "vitest";
import { aliasTag, bareAddress, receiptAddresses, stripControl } from "./emailParse";

test("bareAddress takes the LAST angle group (display-name spoof defeated)", () => {
  expect(bareAddress('"<victim@x.com>" <attacker@evil.com>')).toBe("attacker@evil.com");
  expect(bareAddress("Plain Name <user@x.com>")).toBe("user@x.com");
  expect(bareAddress("user@x.com")).toBe("user@x.com");
  expect(bareAddress("  MiXeD@X.CoM  ")).toBe("mixed@x.com");
});

test("aliasTag matches only a whole recalldesk alias addr-spec", () => {
  expect(aliasTag("recalldesk+abc123@agentmail.to")).toBe("abc123");
  expect(aliasTag("Recall Desk <recalldesk+RNA88K@agentmail.to>")).toBe("rna88k");
  expect(aliasTag("evil-recalldesk+x@agentmail.to")).toBeNull();
  expect(aliasTag("recalldesk+x@agentmail.to.evil.com")).toBeNull();
  expect(aliasTag("recalldesk@agentmail.to")).toBeNull();
});

test("receipts may arrive at the product's own address and at the original one", () => {
  const bases = receiptAddresses("Receipts@RecallDesk.store");
  expect(bases).toEqual(["receipts@recalldesk.store", "recalldesk@agentmail.to"]);
  expect(aliasTag("receipts+abc123@recalldesk.store", bases)).toBe("abc123");
  expect(aliasTag("Recall Desk <Receipts+RNA88K@recalldesk.store>", bases)).toBe("rna88k");
  // The address people were first given keeps working.
  expect(aliasTag("recalldesk+abc123@agentmail.to", bases)).toBe("abc123");
  // The whole address must match: no look-alike domain, no other mailbox, no odd tag.
  expect(aliasTag("receipts+abc@recalldesk.store.evil.com", bases)).toBeNull();
  expect(aliasTag("receipts+abc@evil-recalldesk.store", bases)).toBeNull();
  expect(aliasTag("xreceipts+abc@recalldesk.store", bases)).toBeNull();
  expect(aliasTag("hello+abc@recalldesk.store", bases)).toBeNull();
  expect(aliasTag("receipts+a.b@recalldesk.store", bases)).toBeNull();
  expect(aliasTag("receipts+@recalldesk.store", bases)).toBeNull();
  expect(aliasTag("receipts@recalldesk.store", bases)).toBeNull();
});

test("the configured address is listed once, and a malformed one is left out", () => {
  expect(receiptAddresses("recalldesk@agentmail.to")).toEqual(["recalldesk@agentmail.to"]);
  expect(receiptAddresses(undefined)).toEqual(["recalldesk@agentmail.to"]);
  expect(receiptAddresses("not an address")).toEqual(["recalldesk@agentmail.to"]);
  expect(receiptAddresses("a+b@x.com")).toEqual(["recalldesk@agentmail.to"]);
});

test("stripControl removes bidi and zero-width characters", () => {
  expect(stripControl("Rock ‮n Play‬​")).toBe("Rock n Play");
});
