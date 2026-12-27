import mongoose from 'mongoose';

const extrasSchema = new mongoose.Schema({
  wides: { type: Number, min: 0, default: 0 },
  noBalls: { type: Number, min: 0, default: 0 },
  byes: { type: Number, min: 0, default: 0 },
  legByes: { type: Number, min: 0, default: 0 },
}, { _id: false });

const wicketSchema = new mongoose.Schema({
  kind: { type: String, required: true },
  playerOut: { type: String, required: true },
}, { _id: false });

const ballSchema = new mongoose.Schema({
  matchId: { type: String, required: true, index: true },
  seq: { type: Number, min: 1, required: true },
  cycle: { type: Number, min: 1, required: true },
  innings: { type: Number, enum: [1, 2], required: true },
  over: { type: Number, min: 1, max: 20, required: true },
  ball: { type: Number, min: 1, max: 6, required: true },
  striker: { type: String, required: true },
  nonStriker: { type: String, required: true },
  bowler: { type: String, required: true },
  runsOffBat: { type: Number, min: 0, max: 6, required: true },
  extras: { type: extrasSchema, default: () => ({}) },
  wicket: { type: wicketSchema, default: null },
  legal: { type: Boolean, required: true },
}, { timestamps: { createdAt: true, updatedAt: false }, versionKey: false });

ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, cycle: 1, seq: 1 });

export default mongoose.models.Ball ?? mongoose.model('Ball', ballSchema);