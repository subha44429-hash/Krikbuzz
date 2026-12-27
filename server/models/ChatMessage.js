import mongoose from 'mongoose';

const chatMessageSchema = new mongoose.Schema({
  matchId: { type: String, required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  name: { type: String, required: true, maxlength: 80 },
  text: { type: String, required: true, minlength: 1, maxlength: 240 },
}, { timestamps: { createdAt: true, updatedAt: false }, versionKey: false });

chatMessageSchema.index({ matchId: 1, createdAt: -1 });
chatMessageSchema.index({ matchId: 1, createdAt: -1, _id: -1 });

export default mongoose.models.ChatMessage ?? mongoose.model('ChatMessage', chatMessageSchema);
