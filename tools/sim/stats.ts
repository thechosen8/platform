// Summary statistics of a simulator run (spec 002, FR-031; tasks T035): finish rate, places per
// seat, match length, bot answers the host refused, and decisions the stand-in played for a player.
// Counts only. Nothing here holds a state, a view or an action, so nothing here can print one.

/** What the statistics take from one finished match. */
export interface MatchFacts {
  finished: boolean;                // the match ended by the game's own end
  steps: number;                    // steps resolved
  places: readonly number[] | null; // by seat, when the match gave a result
  rejectedBotActions: number;       // bot answers that were late or illegal (the host's `incidents`)
  autopilotUses: number;            // decisions the stand-in answered for a player (the host's `missedTotal`)
}

export interface TableStats {
  table: number;                    // index in the game's tables
  label: string;
  seats: number;
  matches: number;
  finished: number;
  steps: { total: number; min: number; max: number };
  places: number[][];               // places[seat][place - 1]: how often that seat finished in that place
  rejectedBotActions: number;
  autopilotUses: number;
}

export interface RunStats {
  matches: number;
  finished: number;
  finishRate: number;               // finished / matches, 1 when no match was played
  steps: { mean: number; min: number; max: number };
  rejectedBotActions: number;
  autopilotUses: number;
  tables: (TableStats & { finishRate: number; meanSteps: number; meanPlace: number[] })[];
}

export function tableStats(table: number, label: string, seats: number): TableStats {
  return {
    table, label, seats, matches: 0, finished: 0, steps: { total: 0, min: 0, max: 0 },
    places: Array.from({ length: seats }, () => Array.from({ length: seats }, () => 0)),
    rejectedBotActions: 0, autopilotUses: 0,
  };
}

/** Counts one match into its table's statistics. */
export function addMatch(stats: TableStats, match: MatchFacts): void {
  stats.steps.min = stats.matches === 0 ? match.steps : Math.min(stats.steps.min, match.steps);
  stats.steps.max = Math.max(stats.steps.max, match.steps);
  stats.steps.total += match.steps;
  stats.matches++;
  if (match.finished) stats.finished++;
  stats.rejectedBotActions += match.rejectedBotActions;
  stats.autopilotUses += match.autopilotUses;
  if (match.places === null) return;
  match.places.forEach((place, seat) => {
    const row = stats.places[seat];
    if (row !== undefined && Number.isInteger(place) && place >= 1 && place <= row.length) row[place - 1]!++;
  });
}

/** A ratio rounded to four places, so that the summary reads the same on every runtime. */
function ratio(part: number, whole: number, empty: number): number {
  return whole === 0 ? empty : Math.round((part / whole) * 1e4) / 1e4;
}

/** The mean place of each seat over the matches that gave a result; 0 for a seat with none. */
function meanPlaces(places: readonly (readonly number[])[]): number[] {
  return places.map((row) => {
    const placed = row.reduce((sum, count) => sum + count, 0);
    return ratio(row.reduce((sum, count, index) => sum + count * (index + 1), 0), placed, 0);
  });
}

/** The statistics of a whole run from those of its tables. */
export function runStats(tables: readonly TableStats[]): RunStats {
  const played = tables.filter((table) => table.matches > 0);
  const matches = played.reduce((sum, table) => sum + table.matches, 0);
  const finished = played.reduce((sum, table) => sum + table.finished, 0);
  return {
    matches,
    finished,
    finishRate: ratio(finished, matches, 1),
    steps: {
      mean: ratio(played.reduce((sum, table) => sum + table.steps.total, 0), matches, 0),
      min: played.reduce((least, table) => Math.min(least, table.steps.min), played[0]?.steps.min ?? 0),
      max: played.reduce((most, table) => Math.max(most, table.steps.max), 0),
    },
    rejectedBotActions: played.reduce((sum, table) => sum + table.rejectedBotActions, 0),
    autopilotUses: played.reduce((sum, table) => sum + table.autopilotUses, 0),
    tables: tables.map((table) => ({
      ...table,
      finishRate: ratio(table.finished, table.matches, 1),
      meanSteps: ratio(table.steps.total, table.matches, 0),
      meanPlace: meanPlaces(table.places),
    })),
  };
}

function percent(rate: number): string {
  return `${(rate * 100).toFixed(2).replace(/\.?0+$/, '')}%`;
}

/** The statistics as lines of text: one for the run, one for each table that was played. */
export function formatStats(stats: RunStats): string[] {
  const lines = [
    `matches ${stats.matches}, finished ${stats.finished} (finish rate ${percent(stats.finishRate)}), `
    + `steps mean ${stats.steps.mean} min ${stats.steps.min} max ${stats.steps.max}, `
    + `rejected bot actions ${stats.rejectedBotActions}, autopilot uses ${stats.autopilotUses}`,
  ];
  for (const table of stats.tables) {
    if (table.matches === 0) continue;
    lines.push(
      `  table ${table.table} (${table.label}): matches ${table.matches}, finish rate ${percent(table.finishRate)}, `
      + `steps mean ${table.meanSteps} max ${table.steps.max}, mean place by seat ${table.meanPlace.join(' ')}, `
      + `rejected bot actions ${table.rejectedBotActions}, autopilot uses ${table.autopilotUses}`,
    );
  }
  return lines;
}
