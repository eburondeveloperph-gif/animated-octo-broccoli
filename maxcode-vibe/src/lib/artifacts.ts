export type OrbitZeroMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
};

export type OrbitZeroArtifact = {
  id: string;
  index: number;
  lang: string;
  file?: string;
  title: string;
  code: string;
  sourceMessageId: string;
};

function parseInfoString(info: string): { lang: string; file?: string } {
  const tokens = info
    .trim()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const lang = tokens[0] ?? "text";

  let file: string | undefined;
  for (const token of tokens.slice(1)) {
    if (token.startsWith("file=")) file = token.slice("file=".length);
    if (token.startsWith("path=")) file = token.slice("path=".length);
  }

  // Common pattern: ```tsx src/app/page.tsx
  if (!file) {
    const maybePath = tokens[1];
    if (maybePath && (maybePath.includes("/") || maybePath.includes("."))) {
      file = maybePath;
    }
  }

  return { lang, file };
}

export function extractArtifacts(messages: OrbitZeroMessage[]): OrbitZeroArtifact[] {
  const artifacts: OrbitZeroArtifact[] = [];
  let counter = 0;

  for (const m of messages) {
    if (m.role !== "assistant") continue;

    const re = /```([^\n`]*)\n([\s\S]*?)```/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(m.content)) !== null) {
      counter += 1;
      const info = match[1] ?? "";
      const code = (match[2] ?? "").replace(/\n$/, "");

      const { lang, file } = parseInfoString(info);
      const title = file ? file : `Block ${counter} (${lang})`;

      artifacts.push({
        id: `${m.id}:${counter}`,
        index: counter,
        lang,
        file,
        title,
        code,
        sourceMessageId: m.id,
      });
    }
  }

  return artifacts;
}

