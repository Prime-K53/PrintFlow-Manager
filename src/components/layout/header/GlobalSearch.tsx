import React from 'react';
import { Search } from 'lucide-react';
import type { HeaderTier } from '../../../hooks/useResponsiveHeader';

interface GlobalSearchProps {
  tier: HeaderTier;
  onOpen: () => void;
}

/**
 * Entry point to the existing Command Palette. Widths are handled by the
 * header breakpoints so the control never competes with navigation for room.
 */
export const GlobalSearch: React.FC<GlobalSearchProps> = ({ tier, onOpen }) => {
  if (tier === 'mobile') {
    return (
      <button
        type="button"
        className="hdr-icon-btn"
        onClick={onOpen}
        title="Search anything (Ctrl+K)"
        aria-label="Search records and open the Command Palette"
        aria-keyshortcuts="Control+K Meta+K"
      >
        <Search aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
      </button>
    );
  }

  return (
    <button
      type="button"
      className="hdr-search"
      onClick={onOpen}
      title="Search transactions, customers, jobs (Ctrl+K)"
      aria-label="Search transactions, customers, jobs"
      aria-keyshortcuts="Control+K Meta+K"
    >
      <Search aria-hidden="true" className="hdr-search-icon" strokeWidth={1.9} />
      <span className="hdr-search-label hdr-search-label-full">
        Search transactions, customers, jobs
      </span>
      <span className="hdr-search-label hdr-search-label-short">
        Search transactions, jobs…
      </span>
    </button>
  );
};
