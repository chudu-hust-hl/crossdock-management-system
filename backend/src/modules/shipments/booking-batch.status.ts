/** A row the batch can leave behind: booking failed, or planning finished or failed. */
export function rowIsSettled(row: {
  status: string;
  planStatus?: string;
}): boolean {
  if (row.status === 'FAILED') {
    return true;
  }
  return (
    row.status === 'BOOKED' &&
    (row.planStatus === 'PLANNED' || row.planStatus === 'FAILED')
  );
}

/** `FINISHED` only when every row has settled. A booked row still `PENDING` keeps the batch open. */
export function refreshBatchStatus(batch: {
  status: 'PENDING' | 'FINISHED';
  rows: { status: string; planStatus?: string }[];
}): void {
  batch.status = batch.rows.every(rowIsSettled) ? 'FINISHED' : 'PENDING';
}
