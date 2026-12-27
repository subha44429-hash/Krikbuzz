import mongoose from 'mongoose';

const predictionSchema = new mongoose.Schema({
  matchId: { type: String, required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  cycle: { type: Number, min: 1, required: true },
  innings: { type: Number, enum: [1, 2], required: true },
  over: { type: Number, min: 1, max: 20, required: true },
  bucket: { type: String, enum: ['0-5', '6-10', '11+'], required: true },
  lockedAt: { type: Date, default: null },
  points: { type: Number, enum: [0, 3, 10], default: null },
  scoredRuns: { type: Number, min: 0, default: null },
  scoredAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false });

predictionSchema.index({ matchId: 1, cycle: 1, innings: 1, over: 1, userId: 1 }, { unique: true });
predictionSchema.index({ matchId: 1, cycle: 1, points: -1, createdAt: 1 });
predictionSchema.index({ matchId: 1, cycle: 1, innings: 1, over: 1, scoredAt: 1 });
predictionSchema.index({ matchId: 1, createdAt: -1, _id: -1 });

export default mongoose.models.Prediction ?? mongoose.model('Prediction', predictionSchema);
