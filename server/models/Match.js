import mongoose from 'mongoose';

const teamSchema = new mongoose.Schema({
  name: { type: String, required: true },
  code: { type: String, required: true },
  players: { type: [String], required: true },
  bowlers: { type: [String], required: true },
}, { _id: false });

const matchSchema = new mongoose.Schema({
  matchId: { type: String, required: true, unique: true, immutable: true },
  status: { type: String, enum: ['live'], default: 'live', required: true },
  format: { type: String, enum: ['T20'], default: 'T20', required: true },
  teams: { type: [teamSchema], required: true },
  cycle: { type: Number, min: 1, default: 1, required: true },
  innings: { type: Number, enum: [1, 2], default: 1, required: true },
  lastSeq: { type: Number, min: 0, default: 0, required: true },
  simulatorOwner: { type: String, default: null },
  leaseUntil: { type: Date, default: () => new Date(0) },
}, { timestamps: true, versionKey: false });

export default mongoose.models.Match ?? mongoose.model('Match', matchSchema);