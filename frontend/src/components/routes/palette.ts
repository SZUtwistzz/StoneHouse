/**
 * Quality colours for chains: calm, readable on the night sky and on paper.
 * The grade comes from the server; the page only maps it to a colour.
 */
export type Grade = 'excellent' | 'good' | 'fair' | 'poor';

export const GRADE_COLOR: Record<Grade, string> = {
  excellent: '#74D3C0', // sea glass
  good: '#B5D68A', // sage
  fair: '#EBC07A', // amber
  poor: '#E59A8C', // coral
};
export const MUTED = '#8A97A3'; // down or not measured

export const GRADE_ORDER: Grade[] = ['excellent', 'good', 'fair', 'poor'];
export const GRADE_LABEL: Record<Grade, string> = { excellent: '优秀', good: '良好', fair: '一般', poor: '风险高' };

export function chainColor(grade: Grade | null | undefined, status: 'ok' | 'degraded' | 'down'): string {
  if (status === 'down' || !grade) return MUTED;
  return GRADE_COLOR[grade];
}
