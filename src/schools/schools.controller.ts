import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  ParseEnumPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SchoolsService } from './schools.service.js';
import { MembersService } from './members.service.js';
import { InvitesService } from './invites.service.js';
import {
  AdminSchoolsQueryDto,
  CheckSubdomainQueryDto,
  CreateSchoolDto,
  DomainCheckQueryDto,
  InviteDto,
  JoinCodeSettingsDto,
  JoinSchoolDto,
  MembersQueryDto,
  SchoolStatusDto,
  UpdateSchoolDto,
} from './dto/school.dto.js';
import { Public } from '../common/decorators/public.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ParseObjectIdPipe } from '../common/pipes/parse-object-id.pipe.js';
import { Role } from '../users/schemas/user.schema.js';
import { localeFromCookie } from '../mail/templates.js';
import type { JwtUser } from '../common/types.js';
import { MAX_UPLOAD_BYTES } from '../uploads/uploads.service.js';

/** The school images an owner can set. */
const SCHOOL_IMAGES = { logo: 'logo', cover: 'cover' } as const;
type SchoolImage = keyof typeof SCHOOL_IMAGES;
const imageParam = new ParseEnumPipe(SCHOOL_IMAGES);

@ApiTags('schools')
@ApiBearerAuth()
@Controller('schools')
export class SchoolsController {
  constructor(
    private schools: SchoolsService,
    private members: MembersService,
    private invites: InvitesService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('check-subdomain')
  checkSubdomain(@Query() q: CheckSubdomainQueryDto) {
    return this.schools.checkSubdomain(q.name);
  }

  /** Creates a school owned by the caller (pending until an admin approves it). */
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post()
  create(@CurrentUser() u: JwtUser, @Body() dto: CreateSchoolDto) {
    return this.schools.create(u.sub, dto);
  }

  /** The caller's school and role, or their pending join request. */
  @Get('me')
  mine(@CurrentUser() u: JwtUser) {
    return this.schools.mine(u.sub);
  }

  @Patch('me')
  update(@CurrentUser() u: JwtUser, @Body() dto: UpdateSchoolDto) {
    return this.schools.update(u.sub, dto);
  }

  // ---------- logo and cover ----------

  /** Multipart upload, field "file". Replaces the current image. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(200)
  @Post('me/images/:field')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  setImage(
    @CurrentUser() u: JwtUser,
    @Param('field', imageParam) field: SchoolImage,
    @UploadedFile() file?: { buffer: Buffer },
  ) {
    return this.schools.setImage(u.sub, field, file);
  }

  @Delete('me/images/:field')
  removeImage(@CurrentUser() u: JwtUser, @Param('field', imageParam) field: SchoolImage) {
    return this.schools.removeImage(u.sub, field);
  }

  @Get('me/storage')
  storage(@CurrentUser() u: JwtUser) {
    return this.schools.storageUsage(u.sub);
  }

  // ---------- join code ----------

  @Get('me/join-code')
  joinCode(@CurrentUser() u: JwtUser) {
    return this.members.joinCode(u.sub);
  }

  @HttpCode(200)
  @Post('me/join-code/regenerate')
  regenerateJoinCode(@CurrentUser() u: JwtUser) {
    return this.members.regenerateJoinCode(u.sub);
  }

  @Patch('me/join-code')
  updateJoinCode(@CurrentUser() u: JwtUser, @Body() dto: JoinCodeSettingsDto) {
    return this.members.updateJoinCode(u.sub, dto);
  }

  /** Asks to join with a code; the owner approves. Few tries, so codes can't be guessed. */
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @Post('join')
  join(@CurrentUser() u: JwtUser, @Body() dto: JoinSchoolDto, @Headers('cookie') cookie?: string) {
    return this.members.requestJoin(u.sub, dto.code, localeFromCookie(cookie));
  }

  @Delete('join')
  cancelJoin(@CurrentUser() u: JwtUser) {
    return this.members.cancelRequest(u.sub);
  }

  @HttpCode(200)
  @Post('leave')
  leave(@CurrentUser() u: JwtUser) {
    return this.members.leave(u.sub);
  }

  // ---------- members ----------

  @Get('me/members')
  listMembers(@CurrentUser() u: JwtUser, @Query() q: MembersQueryDto) {
    return this.members.list(u.sub, q.status);
  }

  @HttpCode(200)
  @Post('me/members/:id/approve')
  approve(
    @CurrentUser() u: JwtUser,
    @Param('id', ParseObjectIdPipe) id: string,
    @Headers('cookie') cookie?: string,
  ) {
    return this.members.approve(u.sub, id, localeFromCookie(cookie));
  }

  @HttpCode(200)
  @Post('me/members/:id/reject')
  reject(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.members.reject(u.sub, id);
  }

  @Delete('me/members/:id')
  removeMember(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.members.remove(u.sub, id);
  }

  // ---------- invites ----------

  @Throttle({ default: { limit: 20, ttl: 600_000 } })
  @Post('me/invites')
  invite(@CurrentUser() u: JwtUser, @Body() dto: InviteDto, @Headers('cookie') cookie?: string) {
    return this.invites.create(u.sub, dto.email, localeFromCookie(cookie));
  }

  @Get('me/invites')
  listInvites(@CurrentUser() u: JwtUser) {
    return this.invites.list(u.sub);
  }

  @Delete('me/invites/:id')
  revokeInvite(@CurrentUser() u: JwtUser, @Param('id', ParseObjectIdPipe) id: string) {
    return this.invites.revoke(u.sub, id);
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('invites/:token')
  previewInvite(@Param('token') token: string) {
    return this.invites.preview(token);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('invites/:token/accept')
  acceptInvite(@CurrentUser() u: JwtUser, @Param('token') token: string) {
    return this.invites.accept(u.sub, token);
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.Admin)
@Controller('admin/schools')
export class AdminSchoolsController {
  constructor(private schools: SchoolsService) {}

  @Get()
  list(@Query() q: AdminSchoolsQueryDto) {
    return this.schools.adminList(q);
  }

  @Patch(':id')
  setStatus(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: SchoolStatusDto,
    @Headers('cookie') cookie?: string,
  ) {
    return this.schools.adminSetStatus(id, dto.status, localeFromCookie(cookie));
  }
}

@ApiTags('public')
@Controller()
export class PublicSchoolsController {
  constructor(private schools: SchoolsService) {}

  /** The public page of an active school. */
  @Public()
  @Get('public/schools/:subdomain')
  profile(@Param('subdomain') subdomain: string) {
    return this.schools.publicProfile(subdomain);
  }

  /**
   * Caddy's on-demand TLS "ask" endpoint: 200 when a certificate may be issued for the
   * domain, 404 otherwise. Only reveals what the public pages already show.
   */
  @Public()
  @SkipThrottle()
  @Get('internal/domain-check')
  async domainCheck(@Query() q: DomainCheckQueryDto) {
    if (!(await this.schools.domainAllowed(q.domain))) throw new NotFoundException('Unknown domain');
    return { data: { ok: true } };
  }
}
