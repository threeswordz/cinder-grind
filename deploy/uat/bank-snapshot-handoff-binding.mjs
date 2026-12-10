// Internal composition seam: the snapshot and canonical envelope are generated
// inside the same read-only fixture transaction, not supplied by the CLI caller.
const hold = code => ({status:'HOLD',issues:[{code,side:'snapshot',row:0}],writeCount:0,actualReconciliation:false,postingAuthorized:false,closeAuthorized:false,productionAuthorized:false});
const sha = /^[a-f0-9]{64}$/u;
export function bindSnapshotHandoff(snapshot, expectedFingerprint, envelope, review, prepare) {
  if (typeof expectedFingerprint !== 'string' || !sha.test(expectedFingerprint)) return hold('BANK_HANDOFF_PIN_REQUIRED');
  if (snapshot.status === 'HOLD') return {...snapshot,closeAuthorized:false};
  if (snapshot.snapshotFingerprint !== expectedFingerprint || snapshot.pinStatus !== 'MATCHED') return hold('BANK_SNAPSHOT_PIN_MISMATCH');
  const handoff = prepare(envelope, review);
  if (handoff.status === 'HOLD') return {...handoff,closeAuthorized:false};
  if (handoff.sourceFingerprint !== snapshot.sourceFingerprint) return hold('BANK_HANDOFF_SOURCE_MISMATCH');
  return {...handoff,snapshotFingerprint:snapshot.snapshotFingerprint,statementFingerprint:snapshot.statementFingerprint,pinStatus:'MATCHED',snapshotScope:'EXPLICIT_SELECTED_PAYMENT_IDS_ONLY',accountAssignmentVerified:false,statementCompletenessVerified:false,writeCount:0,actualReconciliation:false,postingAuthorized:false,closeAuthorized:false,productionAuthorized:false,
    ...(snapshot.balanceControlStatus==='MATCHED'?{balanceControlStatus:'MATCHED'}:{})};
}
