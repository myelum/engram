/** The numbers behind the plot, as tables. */

import { IDENTICAL_TASK_ROWS, INDEXING_CAPTION, INDEXING_ROWS } from "../lib/benchmark-data.ts";
import { formatNumber } from "../lib/format.ts";

const COLUMNS = [
  "From scratch",
  "Written handoff",
  "v1.0 boot",
  "v1.3 resume",
  "v1.4 brief",
  "v1.4 result",
  "v1.0 to v1.4",
];

function cells(row: (typeof IDENTICAL_TASK_ROWS)[number]): readonly (readonly [string, string])[] {
  const values = [
    formatNumber(row.scratchTokens),
    formatNumber(row.handoffTokens),
    formatNumber(row.v10Tokens),
    formatNumber(row.v13Tokens),
    formatNumber(row.v14Tokens),
    row.v14PassAndTime,
    row.v10ToV14Delta,
  ];
  return COLUMNS.map((column, i) => [column, values[i] ?? ""]);
}

export function ResultsTable() {
  return (
    <div className="exhibit">
      <h3>The same three tasks, five ways</h3>
      <p className="note">
        Median prompt tokens. Earlier setup: 105 read-only runs on Engram 1.0 to 1.4, not isolated.
        Do not compare these with the 1.5.0 numbers above.
      </p>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: keyboards must be able to scroll the table */}
      <section className="table-scroll" aria-label="Read-only results table" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Model</th>
              {COLUMNS.map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {IDENTICAL_TASK_ROWS.map((row) => (
              <tr key={row.id}>
                <th scope="row">
                  {row.modelLabel}
                  <span>{row.harnessNote}</span>
                </th>
                {cells(row).map(([column, value]) => (
                  <td
                    key={column}
                    className={column === "v1.4 brief" ? "num best" : "num"}
                    data-column={column}
                  >
                    {value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

export function Latency() {
  return (
    <div className="latency">
      <dl>
        {INDEXING_ROWS.map((row) => {
          const [value = "", unit = ""] = row.time.split(" ");
          return (
            <div key={row.id}>
              <dd className="num">
                {value}
                <span>{unit}</span>
              </dd>
              <dt>{row.operation}</dt>
            </div>
          );
        })}
      </dl>
      <p className="note">{INDEXING_CAPTION}</p>
    </div>
  );
}
