import type { Column } from "@/components/bolt";

/** Leaves out the columns that would be blank on every row shown. Columns with only buttons in them stay. */
export function filled<T>(rows: T[], columns: Column<T>[]): Column<T>[] {
  if (!rows.length) return columns;
  return columns.filter(
    (c) =>
      !c.value ||
      rows.some((r) => {
        const v = c.value!(r);
        return v != null && v !== "";
      }),
  );
}
