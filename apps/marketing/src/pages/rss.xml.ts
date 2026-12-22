import rss from "@astrojs/rss";
import type { APIContext } from "astro";
import { getCollection } from "astro:content";

const migratedLinks: Record<string, string> = {
  "annotate-any-web-page-or-html-file":
    "https://docs.plannotator.ai/learn/annotate-any-web-page-or-html-file",
  "continuously-improve-claude-code-plans":
    "https://docs.plannotator.ai/code-context/compound-with-plannotator",
  "local-diff-review-for-coding-agents":
    "https://docs.plannotator.ai/learn/local-diff-review-for-coding-agents",
  "plan-diff-see-what-changed":
    "https://docs.plannotator.ai/learn/plan-diff-see-what-changed",
  "plannotator-meets-pi": "https://docs.plannotator.ai/open-source/agents/pi",
  "sharing-plans-with-your-team":
    "https://docs.plannotator.ai/open-source/workflows/sharing",
  welcome: "https://docs.plannotator.ai/open-source/",
};

interface BlogEntry {
  id: string;
  data: {
    title: string;
    description: string;
    date: Date;
    draft?: boolean;
  };
}

export const GET = async (context: APIContext) => {
  const allPosts: BlogEntry[] = await getCollection("blog");
  const posts = allPosts
    .filter((post: BlogEntry) => !post.data.draft)
    .sort(
      (a: BlogEntry, b: BlogEntry) =>
        b.data.date.getTime() - a.data.date.getTime()
    );

  return await rss({
    title: "Plannotator Blog",
    description: "News and updates from Plannotator",
    site: context.site!,
    items: posts.map((post: BlogEntry) => ({
      title: post.data.title,
      description: post.data.description,
      pubDate: post.data.date,
      link: migratedLinks[post.id] ?? `/blog/${post.id}/`,
    })),
  });
};
