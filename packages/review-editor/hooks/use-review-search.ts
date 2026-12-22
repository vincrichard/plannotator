import { useCallback, useMemo, useRef, useState } from "react";

import {
  groupReviewSearchMatches,
  buildSearchIndex,
  findMatchesInIndex,
} from "../utils/review-search";
import type {
  ReviewSearchMatch,
  ReviewSearchableDiffFile,
} from "../utils/review-search";
import { noop, hasText } from "../utils/values";
import { useOnChange } from "./use-on-change";

const getWrappedMatchIndex = (
  matchCount: number,
  currentIndex: number,
  direction: 1 | -1
): number => {
  if (matchCount === 0) {
    return -1;
  }
  if (currentIndex === -1) {
    return 0;
  }
  return (currentIndex + direction + matchCount) % matchCount;
};

export const isTypingTarget = (target: object | null): boolean => {
  const element = target;
  if (!element || !("tagName" in element)) {
    return false;
  }
  const { tagName } = element;
  return (
    tagName === "INPUT" ||
    tagName === "TEXTAREA" ||
    ("isContentEditable" in element && element.isContentEditable === true)
  );
};

export const shouldHandleReviewSearchShortcut = (
  target: object | null,
  searchInput: object | null
): boolean => !isTypingTarget(target) || target === searchInput;

interface UseReviewSearchOptions {
  files: ReviewSearchableDiffFile[];
  activeFilePath: string | null;
  onRevealMatch?: (match: ReviewSearchMatch) => void;
}

export const useReviewSearch = ({
  files,
  activeFilePath,
  onRevealMatch,
}: UseReviewSearchOptions) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [activeSearchMatchId, setActiveSearchMatchId] = useState<string | null>(
    null
  );

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useOnChange(searchQuery, () => {
    if (!searchQuery.trim()) {
      setDebouncedSearchQuery("");
      return noop;
    }
    const timeoutId = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 200);
    return () => {
      clearTimeout(timeoutId);
    };
  });

  const isSearchPending =
    searchQuery.trim() !== "" &&
    searchQuery.trim().toLowerCase() !==
      debouncedSearchQuery.trim().toLowerCase();

  const searchIndex = useMemo(() => buildSearchIndex(files), [files]);

  const searchMatches = useMemo(
    () => findMatchesInIndex(searchIndex, debouncedSearchQuery),
    [searchIndex, debouncedSearchQuery]
  );

  const searchGroups = useMemo(
    () => groupReviewSearchMatches(files, searchMatches),
    [files, searchMatches]
  );

  const activeSearchMatch = useMemo(() => {
    if (!hasText(activeSearchMatchId)) {
      return null;
    }
    return (
      searchMatches.find((match) => match.id === activeSearchMatchId) ?? null
    );
  }, [searchMatches, activeSearchMatchId]);

  const activeFileSearchMatches = useMemo(() => {
    if (!hasText(activeFilePath)) {
      return [];
    }
    return searchMatches.filter((match) => match.filePath === activeFilePath);
  }, [activeFilePath, searchMatches]);

  const openSearch = useCallback(() => {
    setIsSearchOpen(true);
    requestAnimationFrame(() => {
      const input = searchInputRef.current;
      if (!input) {
        return;
      }
      input.focus();
      input.select();
    });
  }, []);

  const closeSearch = useCallback(() => {
    setIsSearchOpen(false);
  }, []);

  const clearSearch = useCallback(() => {
    setSearchQuery("");
    setDebouncedSearchQuery("");
    setActiveSearchMatchId(null);
    setIsSearchOpen(false);
  }, []);

  const handleSearchInputChange = useCallback((value: string) => {
    setSearchQuery(value);
    if (value.trim()) {
      setIsSearchOpen(true);
    }
  }, []);

  const activateSearchMatch = useCallback(
    (match: ReviewSearchMatch | null) => {
      setActiveSearchMatchId(match?.id ?? null);
      if (match) {
        onRevealMatch?.(match);
      }
    },
    [onRevealMatch]
  );

  const handleSelectSearchMatch = useCallback(
    (matchId: string) => {
      const match =
        searchMatches.find((candidate) => candidate.id === matchId) ?? null;
      activateSearchMatch(match);
    },
    [searchMatches, activateSearchMatch]
  );

  const stepSearchMatch = useCallback(
    (direction: 1 | -1) => {
      if (searchMatches.length === 0) {
        return;
      }

      const currentIndex = hasText(activeSearchMatchId)
        ? searchMatches.findIndex((match) => match.id === activeSearchMatchId)
        : -1;
      const nextIndex = getWrappedMatchIndex(
        searchMatches.length,
        currentIndex,
        direction
      );
      const nextMatch =
        nextIndex === -1 ? null : (searchMatches[nextIndex] ?? null);
      activateSearchMatch(nextMatch);
    },
    [searchMatches, activeSearchMatchId, activateSearchMatch]
  );

  useOnChange(
    useMemo(
      () => [
        debouncedSearchQuery,
        searchMatches,
        activeSearchMatchId,
        activateSearchMatch,
      ],
      [
        debouncedSearchQuery,
        searchMatches,
        activeSearchMatchId,
        activateSearchMatch,
      ]
    ),
    () => {
      if (!debouncedSearchQuery.trim() || searchMatches.length === 0) {
        setActiveSearchMatchId(null);
        return;
      }

      const stillExists =
        activeSearchMatchId !== null &&
        activeSearchMatchId !== undefined &&
        searchMatches.some((match) => match.id === activeSearchMatchId);

      if (!stillExists) {
        activateSearchMatch(searchMatches[0] ?? null);
      }
    }
  );

  return {
    searchQuery,
    debouncedSearchQuery,
    isSearchPending,
    isSearchOpen,
    activeSearchMatchId,
    activeSearchMatch,
    activeFileSearchMatches,
    searchMatches,
    searchGroups,
    searchInputRef,
    openSearch,
    closeSearch,
    clearSearch,
    stepSearchMatch,
    handleSearchInputChange,
    handleSelectSearchMatch,
  };
};

export type UseReviewSearchResult = ReturnType<typeof useReviewSearch>;
export type { ReviewSearchMatch } from "../utils/review-search";
