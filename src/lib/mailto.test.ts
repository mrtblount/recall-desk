import { expect, test } from "vitest";
import { mailtoHref } from "./mailto";

test("the address stays readable and the subject and body are fully encoded", () => {
  const href = mailtoHref(" claims@maker.example ", "Recall 26-088: refund request", "Hello,\nI own one.\n\nThanks");
  expect(href).toBe(
    "mailto:claims@maker.example?subject=Recall%2026-088%3A%20refund%20request&body=Hello%2C%0D%0AI%20own%20one.%0D%0A%0D%0AThanks",
  );
});

test("characters that would break out of a mailto link cannot", () => {
  const href = mailtoHref("a@b.example", "x&cc=evil@x.example", "line?subject=hijack&body=#frag");
  const url = new URL(href);
  expect(url.pathname).toBe("a@b.example");
  expect(url.searchParams.get("subject")).toBe("x&cc=evil@x.example");
  expect(url.searchParams.get("body")).toBe("line?subject=hijack&body=#frag");
  expect([...url.searchParams.keys()]).toEqual(["subject", "body"]);
  expect(url.hash).toBe("");
});

test("an address typed with a header-injection attempt is one encoded recipient", () => {
  const href = mailtoHref("a@b.example?bcc=spy@x.example", "s", "b");
  expect(href.startsWith("mailto:a@b.example%3Fbcc%3Dspy@x.example?subject=")).toBe(true);
  expect([...new URL(href).searchParams.keys()]).toEqual(["subject", "body"]);
});

test("a missing address still opens a message the user can address themselves", () => {
  expect(mailtoHref("", "s", "b")).toBe("mailto:?subject=s&body=b");
});

test("existing CRLF line endings are not doubled", () => {
  expect(mailtoHref("a@b.example", "s", "one\r\ntwo")).toContain("body=one%0D%0Atwo");
});
