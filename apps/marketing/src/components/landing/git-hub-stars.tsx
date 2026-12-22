import { useState, useEffect } from "react";

const GitHubStars = () => {
  const [stars, setStars] = useState<number | null>(null);

  useEffect(() => {
    const load = async () => {
      try {
        const response = await fetch(
          "https://api.github.com/repos/backnotprop/plannotator"
        );
        const data: unknown = await response.json();
        if (
          typeof data === "object" &&
          data !== null &&
          "stargazers_count" in data &&
          typeof data.stargazers_count === "number" &&
          data.stargazers_count > 0
        ) {
          setStars(data.stargazers_count);
        }
      } catch {
        /* keep the default label */
      }
    };
    void load();
  }, []);

  if (stars === null) {
    return <span>Star on GitHub</span>;
  }

  return (
    <span className="inline-flex items-center gap-1">
      <svg
        className="text-accent h-3 w-3"
        viewBox="0 0 24 24"
        fill="currentColor"
      >
        <path d="M12 .587l3.668 7.568L24 9.306l-6 5.848 1.417 8.259L12 19.446l-7.417 3.967L6 15.154 0 9.306l8.332-1.151z" />
      </svg>
      {stars.toLocaleString()} stars
    </span>
  );
};
export default GitHubStars;
