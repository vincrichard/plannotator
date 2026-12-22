import React from "react";

import logoImage from "../plannotator.webp";
import { nonEmpty } from "../utils/values";
import { ModeToggle } from "./mode-toggle";

interface LandingProps {
  onEnter?: () => void;
  shareBaseUrl?: string;
}

export const Landing: React.FC<LandingProps> = ({ onEnter, shareBaseUrl }) => {
  const demoUrl = nonEmpty(shareBaseUrl) ?? "https://share.plannotator.ai";
  return (
    <div className="bg-background text-foreground min-h-screen">
      {/* Nav */}
      <nav className="bg-background/80 border-border/30 fixed top-0 right-0 left-0 z-50 flex h-12 items-center justify-between border-b px-6 backdrop-blur-sm">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold tracking-tight">
            Plannotator
          </span>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 text-xs">
            <a
              href="https://github.com/backnotprop/plannotator"
              target="_blank"
              rel="noopener noreferrer"
              className="text-muted-foreground hover:text-foreground transition-colors"
            >
              GitHub
            </a>
            <span className="text-muted-foreground/50">|</span>
            <a
              href="https://github.com/backnotprop/plannotator/blob/main/apps/hook/README.md"
              target="_blank"
              rel="noopener noreferrer"
              className="text-muted-foreground hover:text-foreground transition-colors"
            >
              Install
            </a>
          </div>
          <ModeToggle />
        </div>
      </nav>

      {/* Content wrapper with vertical borders */}
      <div className="border-border/30 mx-auto max-w-4xl border-x">
        {/* Hero */}
        <section className="px-8 pt-32 pb-20">
          <div className="max-w-2xl">
            <div className="bg-primary/10 text-primary mb-6 inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-medium">
              <span className="bg-primary h-1.5 w-1.5 animate-pulse rounded-full" />
              For Claude Code &amp; OpenCode
            </div>

            <div className="mb-4 flex items-center gap-6">
              <h1 className="text-4xl leading-[1.1] font-bold tracking-tight md:text-5xl">
                Annotate plans.
                <br />
                <span className="text-muted-foreground">
                  Not in the terminal.
                </span>
              </h1>
              <img
                src={logoImage}
                alt="Plannotator logo"
                className="h-20 w-20 shrink-0 -scale-x-100 object-contain md:h-24 md:w-24"
              />
            </div>

            <p className="text-muted-foreground mb-8 max-w-lg text-lg">
              Interactive Plan Review for coding agents. Mark up and refine
              plans visually, share for team collaboration. Works with Claude
              Code and OpenCode.
            </p>

            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-3">
                {/* YouTube button - Claude Code */}
                <a
                  href="https://www.youtube.com/watch?v=a_AT7cEN_9I"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="bg-secondary inline-flex items-center gap-2 rounded-lg px-5 py-2.5 font-medium text-white transition-opacity hover:opacity-90"
                >
                  <svg
                    className="h-5 w-5"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
                  </svg>
                  Watch for Claude Code
                </a>

                {/* Open Demo button */}
                {onEnter ? (
                  <button
                    type="button"
                    onClick={onEnter}
                    className="bg-primary text-primary-foreground inline-flex items-center gap-2 rounded-lg px-5 py-2.5 font-medium transition-opacity hover:opacity-90"
                  >
                    Open Demo
                    <svg
                      className="h-4 w-4"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth={2}
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M13 7l5 5m0 0l-5 5m5-5H6"
                      />
                    </svg>
                  </button>
                ) : (
                  <a
                    href={demoUrl}
                    className="bg-primary text-primary-foreground inline-flex items-center gap-2 rounded-lg px-5 py-2.5 font-medium transition-opacity hover:opacity-90"
                  >
                    Open Demo
                    <svg
                      className="h-4 w-4"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth={2}
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M13 7l5 5m0 0l-5 5m5-5H6"
                      />
                    </svg>
                  </a>
                )}
              </div>

              {/* OpenCode video link */}
              <a
                href="https://youtu.be/_N7uo0EFI-U"
                target="_blank"
                rel="noopener noreferrer"
                className="text-muted-foreground hover:text-foreground text-sm transition-colors"
              >
                Also watch for OpenCode →
              </a>
            </div>
          </div>
        </section>

        {/* Problem → Solution */}
        <section className="border-border/30 border-t px-8 py-16">
          <div className="grid max-w-2xl gap-8 md:grid-cols-2">
            <div>
              <h3 className="text-muted-foreground mb-3 text-xs font-semibold tracking-wider uppercase">
                The Problem
              </h3>
              <p className="text-foreground/90">
                Coding agents show plans in the terminal. You approve or deny,
                but giving specific feedback means typing everything out. Hard
                to reference exact sections. Zero collaboration features.
              </p>
            </div>
            <div>
              <h3 className="text-muted-foreground mb-3 text-xs font-semibold tracking-wider uppercase">
                The Solution
              </h3>
              <p className="text-foreground/90">
                Select the exact parts of the plan you want to change. Mark for
                deletion, add a comment, or suggest a replacement. Share plans
                with your team. Feedback flows back to your agent automatically.
              </p>
            </div>
          </div>
        </section>

        {/* Privacy & Sharing */}
        <section className="border-border/30 border-t px-8 py-16">
          <div className="grid max-w-2xl gap-8 md:grid-cols-2">
            <div className="flex items-start gap-4">
              <div className="bg-secondary/10 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg">
                <svg
                  className="text-secondary h-5 w-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
                  />
                </svg>
              </div>
              <div>
                <h3 className="mb-1 font-semibold">Runs locally.</h3>
                <p className="text-muted-foreground text-sm">
                  Reviews and saved data stay local by default. Every load
                  checks GitHub for updates, with no current opt-out, but sends
                  no review content.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-4">
              <div className="bg-primary/10 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg">
                <svg
                  className="text-primary h-5 w-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z"
                  />
                </svg>
              </div>
              <div>
                <h3 className="mb-1 font-semibold">
                  Know what a link contains.
                </h3>
                <p className="text-muted-foreground text-sm">
                  Small shares contain compressed, unencrypted content in the
                  URL fragment. Short links upload encrypted ciphertext. Anyone
                  with the full link can read the shared content. Inspired by{" "}
                  <a
                    href="https://github.com/antonmedv/textarea"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary hover:underline"
                  >
                    textarea.my
                  </a>
                  .
                </p>
              </div>
            </div>
            <div className="flex items-start gap-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#7c3aed]/10">
                <svg
                  className="h-5 w-5 text-[#7c3aed]"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
                  />
                </svg>
              </div>
              <div>
                <h3 className="mb-1 font-semibold">Save to Obsidian.</h3>
                <p className="text-muted-foreground text-sm">
                  Approved plans auto-save to your vault with frontmatter and
                  auto-extracted tags. Build a searchable archive of every plan
                  your agents create.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Preview */}
        <section className="border-border/30 border-t px-8 py-16">
          <h2 className="mb-8 text-center text-xl font-semibold">
            What it looks like
          </h2>

          {/* App Preview */}
          <div className="border-border/50 bg-card/50 overflow-hidden rounded-xl border shadow-2xl">
            {/* Mock Header */}
            <div className="bg-card/80 border-border/30 flex h-10 items-center gap-2 border-b px-4">
              <div className="flex gap-1.5">
                <div className="bg-destructive/60 h-2.5 w-2.5 rounded-full" />
                <div className="bg-accent/60 h-2.5 w-2.5 rounded-full" />
                <div className="bg-secondary/60 h-2.5 w-2.5 rounded-full" />
              </div>
              <div className="flex flex-1 justify-center">
                <div className="text-muted-foreground flex items-center gap-1.5 text-xs">
                  <div className="bg-primary/20 h-4 w-4 rounded" />
                  <span>Plannotator</span>
                </div>
              </div>
              <div className="w-16" />
            </div>

            {/* Mock Content */}
            <div className="flex h-80">
              {/* Document Area */}
              <div className="bg-background/50 flex flex-1 items-start justify-center p-6">
                <div className="bg-card border-border/30 w-full max-w-sm rounded-lg border p-5 shadow-lg">
                  {/* Mock heading */}
                  <div className="bg-foreground/80 mb-4 h-3 w-3/4 rounded" />

                  {/* Mock paragraph */}
                  <div className="mb-4 space-y-2">
                    <div className="bg-muted-foreground/30 h-2 w-full rounded" />
                    <div className="bg-muted-foreground/30 h-2 w-5/6 rounded" />
                    <div className="flex items-center gap-1">
                      <div className="bg-muted-foreground/30 h-2 w-1/4 rounded" />
                      <div className="bg-destructive/40 h-2 w-1/3 rounded line-through" />
                      <div className="bg-muted-foreground/30 h-2 w-1/6 rounded" />
                    </div>
                  </div>

                  {/* Mock subheading */}
                  <div className="bg-foreground/60 mt-5 mb-3 h-2.5 w-1/2 rounded" />

                  {/* Mock list */}
                  <div className="mb-4 space-y-2">
                    <div className="flex items-center gap-2">
                      <div className="bg-primary/60 h-1 w-1 rounded-full" />
                      <div className="bg-muted-foreground/30 h-2 w-4/5 rounded" />
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="bg-primary/60 h-1 w-1 rounded-full" />
                      <div className="bg-accent/40 border-accent h-2 w-2/3 rounded border-b" />
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="bg-primary/60 h-1 w-1 rounded-full" />
                      <div className="bg-muted-foreground/30 h-2 w-3/4 rounded" />
                    </div>
                  </div>

                  {/* Mock code block */}
                  <div className="bg-muted/50 space-y-1.5 rounded p-2">
                    <div className="bg-primary/40 h-1.5 w-1/2 rounded" />
                    <div className="bg-muted-foreground/30 h-1.5 w-2/3 rounded" />
                    <div className="bg-secondary/40 h-1.5 w-1/3 rounded" />
                  </div>
                </div>
              </div>

              {/* Mock Sidebar */}
              <div className="border-border/30 bg-card/30 w-48 border-l p-3">
                <div className="text-muted-foreground mb-3 flex items-center justify-between text-[10px] tracking-wider uppercase">
                  <span>Annotations</span>
                  <span className="bg-muted rounded px-1.5 py-0.5 text-[9px]">
                    2
                  </span>
                </div>

                {/* Mock annotation cards */}
                <div className="space-y-2">
                  <div className="border-destructive/30 bg-destructive/5 rounded-md border p-2">
                    <div className="mb-1.5 flex items-center gap-1">
                      <div className="bg-destructive/20 h-3 w-3 rounded" />
                      <span className="text-destructive text-[9px] font-semibold uppercase">
                        Delete
                      </span>
                    </div>
                    <div className="bg-muted h-1.5 w-full rounded" />
                  </div>

                  <div className="border-accent/30 bg-accent/5 rounded-md border p-2">
                    <div className="mb-1.5 flex items-center gap-1">
                      <div className="bg-accent/20 h-3 w-3 rounded" />
                      <span className="text-accent text-[9px] font-semibold uppercase">
                        Comment
                      </span>
                    </div>
                    <div className="bg-muted mb-1 h-1.5 w-3/4 rounded" />
                    <div className="bg-accent/20 h-1.5 w-full rounded" />
                  </div>
                </div>
              </div>
            </div>
          </div>

          <p className="text-muted-foreground mt-6 text-center text-sm">
            Select text → annotate → export feedback
          </p>
        </section>

        {/* How it works */}
        <section className="border-border/30 bg-card/30 border-t px-8 py-16">
          <h2 className="mb-8 text-xl font-semibold">How it works</h2>

          <div className="max-w-2xl space-y-6">
            <Step num={1} title="Agent triggers Plannotator">
              <span className="text-xs">
                <strong>Claude Code:</strong> ExitPlanMode hook opens UI
                <br />
                <strong>OpenCode:</strong> Agent calls submit_plan tool
              </span>
            </Step>

            <Step num={2} title="Annotate visually">
              Select text → choose action (delete, comment, replace) →
              annotations appear in the sidebar
            </Step>

            <Step num={3} title="Approve or request changes">
              Click approve to proceed, or provide feedback with annotations.
              Feedback flows back to your agent automatically.
            </Step>
          </div>
        </section>

        {/* Technical */}
        <section className="border-border/30 bg-card/30 border-t px-8 py-16">
          <h2 className="mb-6 text-xl font-semibold">Technical details</h2>
          <ul className="text-muted-foreground mb-6 max-w-2xl space-y-2 text-sm">
            <li className="flex items-center gap-2">
              <span className="text-primary">•</span>
              Single HTML file build — runs from Bun server on random port
            </li>
            <li className="flex items-center gap-2">
              <span className="text-primary">•</span>
              <strong>Claude Code:</strong> Binary + plugin with
              PermissionRequest hook
            </li>
            <li className="flex items-center gap-2">
              <span className="text-primary">•</span>
              <strong>OpenCode:</strong> npm package with submit_plan tool
            </li>
            <li className="flex items-center gap-2">
              <span className="text-primary">•</span>
              Hash-based URL sharing, with an optional encrypted paste service
            </li>
          </ul>

          <a
            href="https://github.com/backnotprop/plannotator"
            target="_blank"
            rel="noopener noreferrer"
            className="text-muted-foreground hover:text-foreground inline-flex items-center gap-2 text-sm transition-colors"
          >
            <span className="inline-flex items-center overflow-hidden rounded">
              <span className="flex items-center gap-1.5 bg-[#121011] px-2 py-1 text-white">
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                >
                  <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
                </svg>
                <span className="text-xs font-medium">GitHub</span>
              </span>
            </span>
            <span className="underline underline-offset-2">
              View GitHub repository
            </span>
          </a>
        </section>

        {/* Footer */}
        <footer className="border-border/30 border-t px-8 py-8 text-center">
          <p className="text-muted-foreground inline-flex items-center justify-center gap-1 text-xs">
            <a
              href="https://github.com/backnotprop"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground hover:text-primary inline-flex items-center gap-1 transition-colors"
            >
              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
              </svg>
              backnotprop
            </a>{" "}
            ·{" "}
            <a
              href="https://x.com/backnotprop"
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground hover:text-primary transition-colors"
            >
              @backnotprop
            </a>
          </p>
          <p className="text-muted-foreground/60 mt-2 text-xs">
            &copy; 2025 backnotprop. All rights reserved.
          </p>
        </footer>
      </div>
    </div>
  );
};

const Step: React.FC<{
  num: number;
  title: string;
  children: React.ReactNode;
}> = ({ num, title, children }) => (
  <div className="flex gap-4">
    <div className="bg-primary/10 text-primary flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold">
      {num}
    </div>
    <div>
      <h4 className="mb-1 font-medium">{title}</h4>
      <p className="text-muted-foreground text-sm">{children}</p>
    </div>
  </div>
);
