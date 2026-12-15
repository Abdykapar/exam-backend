#!/usr/bin/env node
/**
 * Removes what a load test left behind: the guests who joined the test exam,
 * their attempts and proctoring violations, and (with --delete-exam) the exam.
 * Only for an exam whose title contains LOADTEST.
 *
 * Run on the server from the backend folder, so it finds mongoose and the database settings:
 *   cd /srv/exam/backend
 *   node --env-file=.env scripts/loadtest/cleanup.mjs --exam <examId>                 # counts only
 *   node --env-file=.env scripts/loadtest/cleanup.mjs --exam <examId> --yes           # delete test data
 *   node --env-file=.env scripts/loadtest/cleanup.mjs --exam <examId> --yes --delete-exam
 */
import mongoose from 'mongoose';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({
  options: {
    exam: { type: 'string' },
    yes: { type: 'boolean', default: false },
    'delete-exam': { type: 'boolean', default: false },
  },
});
if (!opt.exam || !mongoose.isValidObjectId(opt.exam)) {
  console.error('Usage: node --env-file=.env scripts/loadtest/cleanup.mjs --exam <examId> [--yes] [--delete-exam]');
  process.exit(2);
}
if (!process.env.MONGO_URI) {
  console.error('MONGO_URI is not set: run with --env-file=.env from the backend folder.');
  process.exit(2);
}

await mongoose.connect(process.env.MONGO_URI);
const db = mongoose.connection.db;
const examId = new mongoose.Types.ObjectId(opt.exam);
try {
  const exam = await db.collection('exams').findOne({ _id: examId }, { projection: { title: 1 } });
  if (!exam) throw new Error('Exam not found');
  if (!/LOADTEST/.test(exam.title)) throw new Error(`Refusing: the title "${exam.title}" doesn't contain LOADTEST`);

  const attemptIds = (await db.collection('attempts').find({ exam: examId }, { projection: { _id: 1 } }).toArray()).map((a) => a._id);
  const guests = { isGuest: true, guestKey: { $regex: `^${opt.exam}:` } };
  const counts = {
    attempts: attemptIds.length,
    violations: await db.collection('exam_violations').countDocuments({ attempt: { $in: attemptIds } }),
    guests: await db.collection('users').countDocuments(guests),
  };
  console.log(`Exam "${exam.title}":`, counts);
  if (!opt.yes) {
    console.log('Nothing deleted. Add --yes to delete these (and --delete-exam to remove the exam too).');
  } else {
    const v = await db.collection('exam_violations').deleteMany({ attempt: { $in: attemptIds } });
    const a = await db.collection('attempts').deleteMany({ exam: examId });
    const u = await db.collection('users').deleteMany(guests);
    console.log(`Deleted ${a.deletedCount} attempts, ${v.deletedCount} violations, ${u.deletedCount} guests.`);
    if (opt['delete-exam']) {
      await db.collection('exams').deleteOne({ _id: examId });
      console.log('Deleted the exam.');
    }
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
