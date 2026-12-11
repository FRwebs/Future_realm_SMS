/** Subjects a pupil chooses between: "Languages: 1 of French, Arabic, Hausa". Written one group to a line. */
export type ChoiceGroup = { name: string; pick: number; subjects: string[] };

const LINE = /^([^:]+):\s*(\d+)\s+of\s+(.+)$/i;

export function parseChoiceGroups(text: string): { groups: ChoiceGroup[]; problems: string[] } {
  const groups: ChoiceGroup[] = [];
  const problems: string[] = [];
  for (const line of text.split("\n").map((part) => part.trim()).filter(Boolean)) {
    const match = LINE.exec(line);
    if (!match) problems.push(`“${line}” is not written as a group. Use, for example, Languages: 1 of French, Arabic.`);
    else groups.push({ name: match[1].trim(), pick: Number(match[2]), subjects: match[3].split(",").map((subject) => subject.trim()).filter(Boolean) });
  }
  return { groups, problems };
}

export const formatChoiceGroups = (groups: ChoiceGroup[] | undefined) => (groups ?? []).map((group) => `${group.name}: ${group.pick} of ${group.subjects.join(", ")}`).join("\n");

/** Whether every group can actually be chosen from: real subjects of the template, a real choice, and no subject in two groups. */
export function checkChoiceGroups(groups: ChoiceGroup[], subjects: string[]): string[] {
  const key = (value: string) => value.trim().toLowerCase();
  const offered = new Set(subjects.map(key));
  const problems: string[] = [];
  const names = new Set<string>();
  const used = new Map<string, string>();
  for (const group of groups) {
    if (names.has(key(group.name))) problems.push(`Two choice groups are called ${group.name}.`);
    names.add(key(group.name));
    const members = new Set(group.subjects.map(key));
    if (members.size < 2) problems.push(`${group.name} needs at least two subjects to choose between.`);
    else if (group.pick < 1 || group.pick >= members.size) problems.push(`${group.name} asks for ${group.pick} of ${members.size}; it must be at least 1 and fewer than ${members.size}.`);
    for (const subject of group.subjects) {
      if (!offered.has(key(subject))) problems.push(`${group.name} lists ${subject}, which is not one of the template's subjects.`);
      const other = used.get(key(subject));
      if (other && other !== group.name) problems.push(`${subject} is in both ${other} and ${group.name}.`);
      used.set(key(subject), group.name);
    }
  }
  return problems;
}
