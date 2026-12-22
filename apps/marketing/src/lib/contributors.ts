// Fetches contributors, issue authors, and discussion participants from GitHub.
// Caches the result in-process so it only fetches once per build / dev session.

interface Person {
  login: string;
  avatarUrl: string;
  url: string;
}

export interface Contributors {
  authors: Person[];
  community: Person[];
}

let cached: Contributors | null = null;

const COAUTHOR_RE = /^Co-authored-by:\s*.+?\s*<(?<email>[^>]+)>\s*$/gimu;
const NOREPLY_ID_RE =
  /^(?<userId>\d+)\+(?<login>[^@]+)@users\.noreply\.github\.com$/u;
const NOREPLY_LOGIN_RE = /^(?<login>[^@]+)@users\.noreply\.github\.com$/u;

const fields = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? { ...value } : {};
const rows = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const person = (value: unknown, rest: boolean): Person | undefined => {
  const user = fields(value);
  if (rest && user.type !== "User") {
    return undefined;
  }
  const { login } = user;
  const avatarUrl = rest ? user.avatar_url : user.avatarUrl;
  const url = rest ? user.html_url : user.url;
  if (
    typeof login === "string" &&
    login &&
    typeof avatarUrl === "string" &&
    typeof url === "string"
  ) {
    return { login, avatarUrl, url };
  }
  return undefined;
};
const fetchJSON = async (
  url: string,
  headers: Record<string, string>
): Promise<unknown> => {
  const res = await fetch(url, { headers });
  return res.ok ? await res.json() : null;
};

const fetchGraphQL = async (token: string, query: string): Promise<unknown> => {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query }),
  });
  return res.ok ? await res.json() : null;
};

const repository = (response: unknown) =>
  fields(fields(fields(response).data).repository);

export const getContributors = async (): Promise<Contributors> => {
  if (cached) {
    return cached;
  }
  const authors = new Map<string, Person>();
  const headers: Record<string, string> = {
    Accept: "application/vnd.github.v3+json",
  };
  const configured: unknown = import.meta.env.GITHUB_TOKEN;
  const token =
    typeof configured === "string" && configured
      ? configured
      : process.env.GITHUB_TOKEN;
  if (typeof token === "string" && token.length > 0) {
    headers.Authorization = `bearer ${token}`;
  }

  // REST /contributors covers the full commit history.
  try {
    const data = await fetchJSON(
      "https://api.github.com/repos/backnotprop/plannotator/contributors?per_page=100",
      headers
    );
    for (const row of rows(data)) {
      const user = person(row, true);
      if (user) {
        authors.set(user.login, user);
      }
    }
  } catch {
    /* render the remaining contributors */
  }

  const community = new Map<string, Person>();

  if (typeof token === "string" && token.length > 0) {
    try {
      // Paginate through all commits to collect every Co-authored-by trailer
      const coAuthorEmails = new Set<string>();
      const collect = async (cursor: string | null): Promise<void> => {
        const afterClause =
          typeof cursor === "string" && cursor.length > 0
            ? `, after: "${cursor}"`
            : "";
        const json = await fetchGraphQL(
          token,
          `{
          repository(owner: "backnotprop", name: "plannotator") {
            defaultBranchRef {
              target {
                ... on Commit {
                  history(first: 100${afterClause}) {
                    pageInfo { hasNextPage endCursor }
                    nodes { message }
                  }
                }
              }
            }
          }
        }`
        );
        const branch = fields(repository(json).defaultBranchRef);
        const history = fields(fields(branch.target).history);
        for (const node of rows(history.nodes)) {
          const { message } = fields(node);
          if (typeof message !== "string") {
            continue;
          }
          for (const match of message.matchAll(COAUTHOR_RE)) {
            const [, email] = match;
            if (typeof email === "string" && email.length > 0) {
              coAuthorEmails.add(email.toLowerCase());
            }
          }
        }
        const page = fields(history.pageInfo);
        if (page.hasNextPage === true && typeof page.endCursor === "string") {
          await collect(page.endCursor);
        }
      };
      await collect(null);
      const emails = coAuthorEmails.values();
      const resolveNext = async (): Promise<void> => {
        const next = emails.next();
        if (next.done === true) {
          return;
        }
        const email = next.value;
        const login =
          NOREPLY_ID_RE.exec(email)?.[2] ?? NOREPLY_LOGIN_RE.exec(email)?.[1];
        let user: Person | undefined;
        if (email.includes("noreply.github.com")) {
          if (login !== undefined && login !== "" && !authors.has(login)) {
            user = person(
              await fetchJSON(`https://api.github.com/users/${login}`, headers),
              true
            );
          }
        } else {
          const data = fields(
            await fetchJSON(
              `https://api.github.com/search/users?q=${encodeURIComponent(email)}+in:email`,
              headers
            )
          );
          user = person(rows(data.items)[0], true);
        }
        if (
          user &&
          (!authors.has(user.login) || email.includes("noreply.github.com"))
        ) {
          authors.set(user.login, user);
        }
        await resolveNext();
      };
      await resolveNext();
      // Issue and discussion authors who aren't code contributors
      const json = await fetchGraphQL(
        token,
        `{
        repository(owner: "backnotprop", name: "plannotator") {
          issues(first: 100, orderBy: { field: CREATED_AT, direction: DESC }) {
            nodes { author { login avatarUrl url } }
          }
          discussions(first: 100, orderBy: { field: CREATED_AT, direction: DESC }) {
            nodes { author { login avatarUrl url } }
          }
        }
      }`
      );
      const repo = repository(json);
      for (const group of [repo.issues, repo.discussions]) {
        for (const node of rows(fields(group).nodes)) {
          const user = person(fields(node).author, false);
          if (user && !authors.has(user.login)) {
            community.set(user.login, user);
          }
        }
      }
    } catch {
      /* Retain contributors fetched before a network failure. */
    }
  }

  cached = {
    authors: [...authors.values()],
    community: [...community.values()],
  };
  return cached;
};
