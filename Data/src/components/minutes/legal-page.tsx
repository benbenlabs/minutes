import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";

export function informationHead(topic: string, description: string) {
  const title = topic + " | Minutes by Benben Labs";
  return {
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
    ],
  };
}

const topics = [
  ["/support", "Support"],
  ["/privacy", "Privacy"],
  ["/known-issues", "Known issues"],
  ["/changelog", "Changelog"],
] as const;

type LegalPageProps = {
  title: string;
  children: ReactNode;
};

export function LegalPage({ title, children }: LegalPageProps) {
  return (
    <main className="mx-auto max-w-3xl px-5 py-6 text-fg sm:px-8 sm:py-10">
      <header className="flex flex-wrap items-center justify-between gap-4 pb-5">
        <Link to="/" className="inline-flex items-center gap-2 font-semibold text-accent-text hover:underline">
          <ArrowLeft size={16} />
          Back to Minutes
        </Link>
        <nav className="flex flex-wrap gap-x-5 gap-y-2" aria-label="Minutes information">
          {topics.map(([to, label]) => (
            <Link
              key={to}
              to={to}
              className="text-muted underline-offset-4 hover:underline"
              activeProps={{ className: "font-semibold text-accent-text underline" }}
            >
              {label}
            </Link>
          ))}
        </nav>
      </header>
      <article className="space-y-4 rounded-lg border border-border-subtle bg-surface p-5 text-base leading-relaxed sm:p-8 [&_a]:text-accent-text [&_a]:underline [&_a]:underline-offset-2 [&_a:hover]:text-accent-hover [&_h2]:mt-7 [&_h2]:text-lg [&_li+li]:mt-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_ul]:list-disc [&_ul]:pl-6">
        <h1 className="text-2xl">{title}</h1>
        {children}
      </article>
      <footer className="mt-5 space-y-2 text-sm text-muted">
        <p>
          Minutes by{" "}
          <a className="text-accent-text underline underline-offset-2" href="https://benbenlabs.com/">
            Benben Labs
          </a>
        </p>
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-accent-text underline-offset-2 [&_a]:underline">
          <a href="/overview/">About Minutes</a>
          <a href="https://github.com/benbenlabs/minutes">GitHub</a>
          <a href="/licenses/">Licenses and credits</a>
          <a href="/licenses/license.txt">Mozilla Public License 2.0</a>
          <a href="/licenses/notice.txt">Project notice</a>
          <a href="/licenses/third-party.txt">Third-party notices</a>
        </div>
      </footer>
    </main>
  );
}
