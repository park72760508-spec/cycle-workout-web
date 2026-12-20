#!/usr/bin/env node
/**
 * 읽기 전용 Firestore 진단 조회 스크립트 (Claude 로컬 진단용).
 * GCP IAM: claude-log-viewer@stelvio-ai.iam.gserviceaccount.com 에 roles/datastore.viewer 부여된 상태에서만 동작.
 *
 * 사용법:
 *   node scripts/diag/firestore-lookup.js <collection> --id <docId>
 *   node scripts/diag/firestore-lookup.js <collection> --where <field> <op> <value> [--limit N]
 *
 * 예:
 *   node scripts/diag/firestore-lookup.js users --where name == 박지성
 *   node scripts/diag/firestore-lookup.js users --id fsykcO6dwUROH1pzK1q8A6hs70l2
 */
const path = require('path');
const admin = require(path.join(__dirname, '..', '..', 'functions', 'node_modules', 'firebase-admin'));

const CRED_PATH =
  '/Users/jiusng_park/.config/gcloud/legacy_credentials/claude-log-viewer@stelvio-ai.iam.gserviceaccount.com/adc.json';

function initApp() {
  const serviceAccount = require(CRED_PATH);
  serviceAccount.project_id = 'stelvio-ai';
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount), projectId: 'stelvio-ai' });
  return admin.firestore();
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const collection = args[0];
  const out = { collection, mode: null };
  const idIdx = args.indexOf('--id');
  const whereIdx = args.indexOf('--where');
  const limitIdx = args.indexOf('--limit');
  if (idIdx >= 0) {
    out.mode = 'id';
    out.id = args[idIdx + 1];
  } else if (whereIdx >= 0) {
    out.mode = 'where';
    out.field = args[whereIdx + 1];
    out.op = args[whereIdx + 2];
    out.value = args[whereIdx + 3];
  }
  out.limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) || 5 : 5;
  return out;
}

(async () => {
  const opts = parseArgs(process.argv);
  if (!opts.collection || !opts.mode) {
    console.error('사용법: node firestore-lookup.js <collection> --id <docId>');
    console.error('     또는 node firestore-lookup.js <collection> --where <field> <op> <value> [--limit N]');
    process.exit(1);
  }
  const db = initApp();
  if (opts.mode === 'id') {
    const snap = await db.collection(opts.collection).doc(opts.id).get();
    if (!snap.exists) {
      console.log('NOT FOUND:', opts.collection, opts.id);
      return;
    }
    console.log(JSON.stringify({ id: snap.id, ...snap.data() }, null, 2));
    return;
  }
  const snap = await db
    .collection(opts.collection)
    .where(opts.field, opts.op, opts.value)
    .limit(opts.limit)
    .get();
  if (snap.empty) {
    console.log('NO MATCH:', opts.collection, opts.field, opts.op, opts.value);
    return;
  }
  snap.docs.forEach((doc) => {
    console.log(JSON.stringify({ id: doc.id, ...doc.data() }, null, 2));
  });
})().catch((e) => {
  console.error('ERROR:', e.message);
  process.exit(1);
});
