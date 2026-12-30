export function closingNotice(daysLeft: number): string {
  return daysLeft === 1
    ? "This account closes tomorrow."
    : `This account closes in ${daysLeft} days.`;
}

export function memberCount(members: number): string {
  return members === 1 ? "1 member" : `${members} members`;
}
