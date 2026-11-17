const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * 将 `YYYY-MM-DD` 字符串严格解析为本地日历日期（避免时区偏移导致差一天）。
 */
export function parseIsoDate(iso?: string | null): Date | undefined {
  if (!iso) return undefined;
  const match = ISO_DATE_PATTERN.exec(iso.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const candidate = new Date(year, month - 1, day);
  if (
    candidate.getFullYear() !== year ||
    candidate.getMonth() !== month - 1 ||
    candidate.getDate() !== day
  ) {
    return undefined;
  }
  return candidate;
}

/**
 * 将本地日历 Date 格式化为 `YYYY-MM-DD`。
 */
export function formatIsoDate(date?: Date | null): string {
  if (!date || Number.isNaN(date.getTime())) return "";
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * 获取当前日历日 `YYYY-MM-DD`（支持按 UTC 日历日或本地日历日）。
 */
export function getTodayIsoDate(useUtc = false, now = new Date()): string {
  if (useUtc) {
    return now.toISOString().slice(0, 10);
  }
  return formatIsoDate(now);
}

/**
 * 判断 `YYYY-MM-DD` 字符串是否合法且处于可选 `[min, max]` 闭区间内。
 */
export function isIsoDateWithinBounds(
  iso: string,
  min?: string,
  max?: string,
): boolean {
  if (!parseIsoDate(iso)) return false;
  if (min && parseIsoDate(min) && iso < min) return false;
  if (max && parseIsoDate(max) && iso > max) return false;
  return true;
}

/**
 * 计算日历下拉选择器的起止月份范围（至少覆盖当前年份前后 10 年，并包容已选/边界日期）。
 */
export function resolveCalendarYearBounds(options: {
  selectedDate?: Date;
  minDate?: Date;
  maxDate?: Date;
  todayDate: Date;
}): { startMonth: Date; endMonth: Date } {
  const { selectedDate, minDate, maxDate, todayDate } = options;
  const baseYear = todayDate.getFullYear();
  const years = [baseYear - 10, baseYear + 10];
  if (selectedDate) years.push(selectedDate.getFullYear());
  if (minDate) years.push(minDate.getFullYear());
  if (maxDate) years.push(maxDate.getFullYear());
  const minYear = Math.min(...years);
  const maxYear = Math.max(...years);
  return {
    startMonth: new Date(minYear, 0, 1),
    endMonth: new Date(maxYear, 11, 1),
  };
}
