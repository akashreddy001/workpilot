// Label colours: a fixed palette that works in light and dark themes.
// No imports, so both the database schema and browser components can use it.
// The database checks the same list (labels_color, migration 0011).
export const LABEL_COLORS = ["gray", "red", "orange", "amber", "green", "teal", "blue", "indigo", "purple", "pink"] as const;
