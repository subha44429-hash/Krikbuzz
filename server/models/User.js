import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, trim: true, lowercase: true },
  name: { type: String, required: true, trim: true, minlength: 1, maxlength: 80 },
  password: { type: String, required: true, select: false },
  role: { type: String, enum: ['fan', 'admin'], default: 'fan', required: true },
}, { timestamps: true, versionKey: false });

userSchema.index({ createdAt: -1, _id: -1 });

export default mongoose.models.User ?? mongoose.model('User', userSchema);
