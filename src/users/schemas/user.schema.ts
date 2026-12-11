import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export enum Role {
  Student = 'student',
  Instructor = 'instructor',
  Admin = 'admin',
}

@Schema({ timestamps: true })
export class User {
  @Prop({ required: true, trim: true }) firstName: string;
  @Prop({ required: true, trim: true }) lastName: string;
  @Prop({ required: true, unique: true, lowercase: true, trim: true })
  email: string;
  // Guests (joined a password-protected exam by link) have no password and can't log in
  @Prop({ select: false }) password?: string;
  @Prop({ type: String, enum: Role, default: Role.Student }) role: Role;
  @Prop() bio?: string;
  @Prop() avatar?: string;
  @Prop({ default: false }) isGuest: boolean;
  /**
   * True once the user proved they own the email (for now: by signing in with Google).
   * Password sign-ups start unverified.
   */
  @Prop({ default: false }) emailVerified: boolean;
  /** Google account id ("sub"), set once the user signs in with Google. */
  @Prop({ unique: true, sparse: true, select: false }) googleId?: string;
  /**
   * Guests only: exam id + normalised name. Rejoining with the same name reuses
   * the guest, so attempt limits apply across joins.
   */
  @Prop({ unique: true, sparse: true }) guestKey?: string;
  /** The school this user is an active member of (owner or teacher). Mirrors SchoolMember. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'School', default: null, index: true })
  school: Types.ObjectId | null;
}

export type UserDocument = HydratedDocument<User>;
export const UserSchema = SchemaFactory.createForClass(User);

// Never leak password hashes, even if a query selects them
UserSchema.set('toJSON', {
  transform: (_doc, ret) => {
    const { password: _password, googleId: _googleId, __v: _v, ...safe } = ret;
    return safe;
  },
});
