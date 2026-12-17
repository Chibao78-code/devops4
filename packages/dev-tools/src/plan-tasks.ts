// Reads the sprint task tables of docs/plan.md (section 5): rows of the form
// | S1-04 | <task> | <acceptance criteria> |

export interface PlanTask {
  id: string;
  sprint: number;
  task: string;
  acceptance: string;
}

/** Splits a markdown table row into cells. Pipes inside `code` spans or escaped as \| stay in the cell. */
export function splitTableRow(row: string): string[] {
  const body = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < body.length; i++) {
    const char = body.charAt(i);
    if (char === '\\' && body.charAt(i + 1) === '|') {
      current += '|';
      i++;
    } else if (char === '`') {
      inCode = !inCode;
      current += char;
    } else if (char === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function parsePlanTasks(markdown: string): PlanTask[] {
  const tasks: PlanTask[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    if (!/^\|\s*S\d+-\d{2}\s*\|/.test(line)) {
      continue;
    }
    const [id = '', task = '', acceptance = ''] = splitTableRow(line);
    const match = /^S(\d+)-\d{2}$/.exec(id);
    if (!match?.[1] || task === '') {
      continue;
    }
    tasks.push({ id, sprint: Number(match[1]), task, acceptance });
  }
  return tasks;
}
