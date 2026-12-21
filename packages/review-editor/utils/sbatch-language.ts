import { registerCustomLanguage, resolveLanguage } from "@pierre/diffs";

registerCustomLanguage(
  "sbatch",
  async () => ({
    default: [
      ...(await resolveLanguage("shellscript")).data,
      {
        name: "sbatch",
        scopeName: "source.sbatch",
        repository: {},
        patterns: [
          {
            begin: "^#SBATCH(?=\\s|$)",
            beginCaptures: { 0: { name: "keyword.control" } },
            end: "$",
            contentName: "string.unquoted",
            patterns: [
              {
                match: "(?<=\\s)(?:--[\\w-]+|-[A-Za-z])",
                name: "constant.other",
              },
            ],
          },
          { include: "source.shell" },
        ],
      },
    ],
  }),
  ["sbatch", "slurm"]
);
