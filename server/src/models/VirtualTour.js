import mongoose from 'mongoose';

/*
 * 360° virtual tour of a listing: one tour per property, rooms (scenes) built from phone panoramas,
 * linked by arrows (hotspots). The JSON shape is kept stable so video-to-tour and auto-stitching
 * can produce the same documents later:
 *   { property, owner, title, status, startSceneId, views,
 *     scenes: [{ _id, name, panoramaUrl, thumbUrl, width, height,
 *                projection: { type: 'sphere'|'partial', haov, vaov },
 *                initialView: { yaw, pitch, hfov }, order,
 *                hotspots: [{ _id, type: 'link'|'info', targetSceneId, yaw, pitch, title, text }] }] }
 */
const { Schema } = mongoose;

const hotspotSchema = new Schema(
  {
    type: { type: String, enum: ['link', 'info'], default: 'link' },
    targetSceneId: { type: String }, // _id (string) of a scene in the same tour, for type=link
    yaw: { type: Number, required: true, min: -180, max: 180 },
    pitch: { type: Number, required: true, min: -90, max: 90 },
    title: { type: String, trim: true, maxlength: 80 }, // for type=info
    text: { type: String, trim: true, maxlength: 500 }, // for type=info
  },
  { _id: true }
);

const sceneSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    panoramaUrl: { type: String, required: true },
    thumbUrl: { type: String, required: true },
    width: Number,
    height: Number,
    projection: {
      type: { type: String, enum: ['sphere', 'partial'], default: 'sphere' },
      haov: { type: Number, default: 360 }, // horizontal angle of view (partial only)
      vaov: { type: Number, default: 180 }, // vertical angle of view (partial only)
    },
    initialView: {
      yaw: { type: Number, default: 0 },
      pitch: { type: Number, default: 0 },
      hfov: { type: Number, default: 100 },
    },
    order: { type: Number, default: 0 },
    hotspots: [hotspotSchema],
  },
  { _id: true, timestamps: true }
);

const virtualTourSchema = new Schema(
  {
    property: { type: Schema.Types.ObjectId, ref: 'Property', required: true, unique: true, index: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, trim: true, maxlength: 120 },
    status: { type: String, enum: ['draft', 'published'], default: 'draft', index: true },
    startSceneId: { type: String },
    scenes: [sceneSchema],
    views: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export default mongoose.model('VirtualTour', virtualTourSchema);
