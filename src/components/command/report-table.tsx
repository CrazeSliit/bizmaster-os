import { th, td, TableWrap } from "@/components/ui/card";
import type { ReportTable } from "@/lib/command";
import { cn } from "@/lib/utils";

/** One Command Centre table, rendered from the same data as its CSV and PDF (16A). */
export function ReportTableView({
  table,
  empty,
  hrefs,
}: {
  table: ReportTable;
  empty: string;
  hrefs?: (string | undefined)[];
}) {
  if (table.rows.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  const align = (i: number) => (table.columns[i].align === "right" ? "text-right tabular-nums" : "");
  return (
    <TableWrap label={table.title}>
      <thead>
        <tr>
          {table.columns.map((c, i) => (
            <th key={i} scope="col" className={cn(th, align(i))}>
              {c.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((r, ri) => (
          <tr key={ri}>
            {r.map((cell, i) =>
              i === 0 ? (
                <th key={i} scope="row" className={cn(td, "text-left font-medium")}>
                  {hrefs?.[ri] ? (
                    <a href={hrefs[ri]} className="hover:underline">
                      {cell}
                    </a>
                  ) : (
                    cell
                  )}
                </th>
              ) : (
                <td key={i} className={cn(td, align(i))}>
                  {cell}
                </td>
              ),
            )}
          </tr>
        ))}
      </tbody>
      {table.total && (
        <tfoot>
          <tr className="font-semibold">
            {table.total.map((cell, i) =>
              i === 0 ? (
                <th key={i} scope="row" className={cn(td, "text-left")}>
                  {cell}
                </th>
              ) : (
                <td key={i} className={cn(td, align(i))}>
                  {cell}
                </td>
              ),
            )}
          </tr>
        </tfoot>
      )}
    </TableWrap>
  );
}
