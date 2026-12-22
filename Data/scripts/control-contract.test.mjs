import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { copyText } from "../src/lib/utils.ts";

// Let Node render the actual TSX without starting a server or writing build files.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@/lib/utils") specifier = "../src/lib/utils.ts";
    else return next(specifier, context);
    return { url: new URL(specifier, import.meta.url).href, shortCircuit: true };
  },
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      fileName: url,
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
      },
    });
    return { source: outputText, format: "module", shortCircuit: true };
  },
});
const { Button } = await import("../src/components/ui/button.tsx");
hooks.deregister();

test("buttons keep native props and allow compact layout overrides", () => {
  const html = renderToStaticMarkup(
    h(
      Button,
      { size: "sm", variant: "outline", type: "submit", disabled: true, className: "min-w-0" },
      "Save",
    ),
  );
  assert.match(html, /^<button .*type="submit"/);
  assert.match(html, / disabled=""/);
  assert.match(html, /\bh-8\b/);
  assert.match(html, /\bmin-w-0\b/);
  assert.doesNotMatch(html, /min-w-24|variant=/);
});

test("asChild styles the link directly", () => {
  const html = renderToStaticMarkup(
    h(Button, { asChild: true, variant: "ghost" }, h("a", { href: "/example" }, "Open")),
  );
  assert.match(html, /^<a .*href="\/example".*>Open<\/a>$/);
  assert.doesNotMatch(html, /type="button"/);
});

test("clipboard success reports the exact text and failure without a DOM returns false", async (t) => {
  const writes = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text) => writes.push(text) },
  });
  t.after(() => delete navigator.clipboard);
  assert.equal(await copyText("a\nb"), true);
  assert.deepEqual(writes, ["a\nb"]);
  delete navigator.clipboard;
  assert.equal(await copyText("a"), false);
});
