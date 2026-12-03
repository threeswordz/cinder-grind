import type {ServerResponse} from 'node:http';
import {bindHrResponseCustody} from './hr-response-custody';
import { Body, Controller, Get, Header, Param, Post, Query, Req, Res, StreamableFile, UnauthorizedException, UseGuards, UseInterceptors, UploadedFile } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '../auth/auth.guard';
import { HR_PRIVATE_ATTACHMENT_MAX_BYTES } from './hr-private-attachment-codec';
import type { UploadedDocumentFile } from '../documents/document-policy.service';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import { HrService } from './hr.service';
import * as input from './hr-input';

function auth(request: AuthenticatedRequest) {
  if (!request.auth) throw new UnauthorizedException();
  return request.auth;
}
function category(value: string) { return input.choice(value, ['identity','bank'] as const); }

@Controller('hr')
@UseGuards(AuthGuard, PermissionGuard)
export class HrController {
  constructor(private readonly hr: HrService) {}

  @Get('companies')
  async companies(@Req() request: AuthenticatedRequest) { return { data: await this.hr.companies(auth(request)) }; }

  @Get('companies/:companyId/employees')
  @RequirePermissions('hr.employment.view')
  async list(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Query() query: unknown) {
    const value = input.object(query, ['after']);
    return { data: await this.hr.list(auth(request), companyId, value.after === undefined ? undefined : input.uuid(value.after)) };
  }

  @Post('companies/:companyId/employees')
  @RequirePermissions('hr.employment.manage')
  @UseGuards(CsrfGuard)
  async create(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Body() body: unknown) {
    return { data: await this.hr.create(auth(request), companyId, body) };
  }

  @Get('companies/:companyId/employees/:employeeId/employment')
  @RequirePermissions('hr.employment.view')
  async history(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('employeeId') employeeId: string) {
    return { data: await this.hr.history(auth(request), companyId, employeeId) };
  }


  @Get('companies/:companyId/employees/:employeeId/documents')
  @RequirePermissions('hr.documents.view')
  async documentHistory(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string,
    @Param('employeeId') employeeId: string, @Query() query: unknown) {
    const value = input.object(query, ['after']);
    const after = value.after === undefined ? 0 : (() => {
      if (typeof value.after !== 'string' || !/^(0|[1-9][0-9]{0,9})$/.test(value.after)) return input.invalid();
      return input.integer(Number(value.after));
    })();
    return { data: await this.hr.documentHistory(auth(request), companyId, employeeId, after) };
  }

  @Get('companies/:companyId/document-types')
  @RequirePermissions('hr.documents.manage')
  async hrDocumentTypes(@Req() request: AuthenticatedRequest,
    @Param('companyId') companyId: string, @Query() query: unknown) {
    const fields = input.object(query, ['after']);
    return { data: await this.hr.documentTypeOptions(auth(request), companyId,
      fields.after === undefined ? undefined : input.uuid(fields.after)) };
  }

  @Post('companies/:companyId/employees/:employeeId/documents')
  @RequirePermissions('hr.documents.manage')
  @UseGuards(CsrfGuard)
  // Explicit memory-only multipart; no diskStorage / upload temp paths.
  @UseInterceptors(FileInterceptor('file', {
    limits: { fileSize: HR_PRIVATE_ATTACHMENT_MAX_BYTES, files: 1, fields: 3, parts: 4 },
  }))
  async documentUpload(@Req() request: AuthenticatedRequest,
    @Param('companyId') companyId: string, @Param('employeeId') employeeId: string,
    @UploadedFile() file: UploadedDocumentFile | undefined, @Body() body: unknown) {
    if (!file || !Buffer.isBuffer(file.buffer)) input.invalid();
    return { data: await this.hr.uploadDocument(auth(request), companyId, employeeId, body,
      { originalname: file.originalname, mimetype: file.mimetype, buffer: file.buffer! }) };
  }

  @Get('companies/:companyId/employees/:employeeId/documents/:attachmentId/download')
  @Header('Access-Control-Expose-Headers','Content-Disposition')
  @RequirePermissions('hr.documents.view')
  async documentDownload(@Req() request: AuthenticatedRequest,
    @Param('companyId') companyId: string, @Param('employeeId') employeeId: string,
    @Param('attachmentId') attachmentId: string,@Res({passthrough:true}) response:ServerResponse) {
    const item = await this.hr.downloadDocument(auth(request), companyId, employeeId, attachmentId);
    const release=bindHrResponseCustody(item.bytes,response);
    try{
      return new StreamableFile(item.bytes, {
        type: item.mimeType, length: item.fileSizeBytes,
        disposition: "attachment; filename*=UTF-8''" + encodeURIComponent(item.fileName),
      });
    }catch(error){release();throw error;}
  }

  @Post('companies/:companyId/employees/:employeeId/employment')
  @RequirePermissions('hr.employment.manage')
  @UseGuards(CsrfGuard)
  async employment(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('employeeId') employeeId: string, @Body() body: unknown) {
    return { data: await this.hr.employment(auth(request), companyId, employeeId, body) };
  }

  @Post('companies/:companyId/employees/:employeeId/employment/:revisionId/reveal')
  @RequirePermissions('hr.identity.view')
  @UseGuards(CsrfGuard)
  async employmentReason(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string,
    @Param('employeeId') employeeId: string, @Param('revisionId') revisionId: string, @Body() body: unknown) {
    input.object(body ?? {}, []);
    return { data: await this.hr.employmentReason(auth(request), companyId, employeeId, revisionId) };
  }

  @Post('companies/:companyId/employees/:employeeId/person-link/status')
  @RequirePermissions('hr.identity.manage')
  @UseGuards(CsrfGuard)
  async linkStatus(@Req() request:AuthenticatedRequest,@Param('companyId') companyId:string,@Param('employeeId') employeeId:string,@Body() body:unknown){
    return {data:await this.hr.checkPersonLink(auth(request),companyId,employeeId,body)};
  }

  @Post('companies/:companyId/employees/:employeeId/person-link')
  @RequirePermissions('hr.identity.manage')
  @UseGuards(CsrfGuard)
  async link(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('employeeId') employeeId: string, @Body() body: unknown) {
    return { data: await this.hr.linkEpisodes(auth(request), companyId, employeeId, body) };
  }

  @Get('companies/:companyId/employees/:employeeId/private/:category')
  async masked(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('employeeId') employeeId: string, @Param('category') kind: string) {
    return { data: await this.hr.privateRead(auth(request), companyId, employeeId, category(kind)) };
  }

  @Get('companies/:companyId/employees/:employeeId/private/:category/history')
  async privateHistory(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('employeeId') employeeId: string, @Param('category') kind: string) {
    return { data: await this.hr.privateHistory(auth(request), companyId, employeeId, category(kind)) };
  }

  @Post('companies/:companyId/employees/:employeeId/private/:category/revisions')
  @UseGuards(CsrfGuard)
  async privateWrite(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('employeeId') employeeId: string,
    @Param('category') kind: string, @Body() body: unknown) {
    return { data: await this.hr.privateWrite(auth(request), companyId, employeeId, category(kind), body) };
  }

  @Post('companies/:companyId/employees/:employeeId/private/:category/reveal')
  @UseGuards(CsrfGuard)
  async reveal(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('employeeId') employeeId: string,
    @Param('category') kind: string, @Body() body: unknown) {
    const value = input.object(body, ['version']);
    return { data: await this.hr.privateRead(auth(request), companyId, employeeId, category(kind), input.integer(value.version, 1)) };
  }

  @Post('companies/:companyId/employees/:employeeId/private/:category/reason')
  @UseGuards(CsrfGuard)
  async privateReason(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('employeeId') employeeId: string,
    @Param('category') kind: string, @Body() body: unknown) {
    const value = input.object(body, ['version']);
    return { data: await this.hr.privateReason(auth(request), companyId, employeeId, category(kind), input.integer(value.version, 1)) };
  }

  @Get('companies/:companyId/access')
  @RequirePermissions('hr.access.manage')
  async access(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Query() query: unknown) {
    const value = input.object(query, ['after']);
    return { data: await this.hr.accessList(auth(request), companyId, value.after === undefined ? undefined : input.uuid(value.after)) };
  }

  @Post('companies/:companyId/access')
  @RequirePermissions('hr.access.manage')
  @UseGuards(CsrfGuard)
  async grant(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Body() body: unknown) {
    return { data: await this.hr.accessWrite(auth(request), companyId, body) };
  }

  @Get('companies/:companyId/attendance-allocation-projects')
  async attendanceAllocationProjects(@Req() request:AuthenticatedRequest,@Param('companyId') companyId:string,@Query() query:unknown) {
    const value=input.object(query,['after']);
    return {data:await this.hr.attendanceAllocationProjects(auth(request),companyId,value.after)};
  }

  @Get('companies/:companyId/projects/:projectId/attendance-allocations')
  async attendanceAllocationList(@Req() request:AuthenticatedRequest,@Param('companyId') companyId:string,@Param('projectId') projectId:string,@Query() query:unknown) {
    const value=input.object(query,['targetCompanyId','targetProjectId','after']);
    return {data:await this.hr.attendanceAllocationList(auth(request),companyId,projectId,input.uuid(value.targetCompanyId),input.uuid(value.targetProjectId),value.after)};
  }

  @Post('companies/:companyId/projects/:projectId/attendance-allocations')
  @UseGuards(CsrfGuard)
  async attendanceAllocationWrite(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('projectId') projectId: string, @Body() body: unknown) {
    return {data:await this.hr.attendanceAllocationWrite(auth(request),companyId,projectId,body)};
  }

  @Get('attendance/site-projects')
  async attendanceSiteProjects(@Req() request: AuthenticatedRequest,@Query() query:unknown) {
    const value=input.object(query,['after']);
    return {data:await this.hr.attendanceSiteProjects(auth(request),value.after)};
  }

  @Get('projects/:projectId/attendance-roster/:workDate')
  async attendanceSiteRoster(@Req() request: AuthenticatedRequest,@Param('projectId') projectId:string,@Param('workDate') workDate:string,@Query() query:unknown) {
    const value=input.object(query,['after']);
    return {data:await this.hr.attendanceSiteRoster(auth(request),projectId,workDate,value.after)};
  }

  @Get('projects/:projectId/attendance/:periodStart/allocations')
  async attendanceAllocations(@Req() request: AuthenticatedRequest, @Param('projectId') projectId: string, @Param('periodStart') periodStart: string) {
    return { data: await this.hr.attendanceAllocationOptions(auth(request), projectId, periodStart) };
  }

  @Get('projects/:projectId/attendance/:periodStart')
  async attendance(@Req() request: AuthenticatedRequest, @Param('projectId') projectId: string, @Param('periodStart') periodStart: string) {
    return { data: await this.hr.attendanceRead(auth(request), projectId, periodStart) };
  }

  @Post('projects/:projectId/attendance/:periodStart')
  @UseGuards(CsrfGuard)
  async attendanceWrite(@Req() request: AuthenticatedRequest, @Param('projectId') projectId: string, @Param('periodStart') periodStart: string, @Body() body: unknown) {
    return { data: await this.hr.attendanceWrite(auth(request), projectId, periodStart, body) };
  }

  @Get('companies/:companyId/attendance-review-projects')
  async attendanceReviewProjects(@Req() request:AuthenticatedRequest,@Param('companyId') companyId:string,@Query() query:unknown) {
    const value=input.object(query,['after']);
    return {data:await this.hr.attendanceReviewProjects(auth(request),companyId,value.after)};
  }

  @Get('companies/:companyId/projects/:projectId/attendance/:periodStart')
  async attendanceReview(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('projectId') projectId: string, @Param('periodStart') periodStart: string) {
    return {data:await this.hr.attendanceReviewRead(auth(request),companyId,projectId,periodStart)};
  }

  @Get('companies/:companyId/projects/:projectId/attendance/:periodStart/history')
  async attendanceHistory(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('projectId') projectId: string, @Param('periodStart') periodStart: string, @Query() query: unknown) {
    const value=input.object(query,['before']);
    const before=value.before===undefined?undefined:typeof value.before==='string'&&/^[1-9][0-9]*$/.test(value.before)?Number(value.before):input.invalid();
    return {data:await this.hr.attendanceReviewHistory(auth(request),companyId,projectId,periodStart,before)};
  }

  @Get('companies/:companyId/projects/:projectId/attendance/:periodStart/history/:version')
  async attendanceHistoryVersion(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('projectId') projectId: string, @Param('periodStart') periodStart: string, @Param('version') version: string) {
    if(!/^[1-9][0-9]*$/.test(version)) input.invalid();
    return {data:await this.hr.attendanceReviewRead(auth(request),companyId,projectId,periodStart,Number(version))};
  }

  @Post('companies/:companyId/projects/:projectId/attendance/:periodStart')
  @UseGuards(CsrfGuard)
  async attendanceReviewWrite(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('projectId') projectId: string, @Param('periodStart') periodStart: string, @Body() body: unknown) {
    return {data:await this.hr.attendanceWrite(auth(request),projectId,periodStart,body,companyId)};
  }

  @Get('companies/:companyId/office-attendance/:periodStart')
  async officeAttendance(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('periodStart') periodStart: string) {
    return { data: await this.hr.officeAttendanceRead(auth(request), companyId, periodStart) };
  }

  @Post('companies/:companyId/office-attendance/:periodStart/preview')
  @UseGuards(CsrfGuard)
  async officeAttendancePreview(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('periodStart') periodStart: string, @Body() body: unknown) {
    return {data:await this.hr.officeAttendancePreview(auth(request),companyId,periodStart,body)};
  }

  @Post('companies/:companyId/office-attendance/:periodStart')
  @UseGuards(CsrfGuard)
  async officeAttendanceWrite(@Req() request: AuthenticatedRequest, @Param('companyId') companyId: string, @Param('periodStart') periodStart: string, @Body() body: unknown) {
    return { data: await this.hr.officeAttendanceWrite(auth(request), companyId, periodStart, body) };
  }

  @Get('projects/:projectId/employees')
  @RequirePermissions('hr.operational.view')
  async operational(@Req() request: AuthenticatedRequest, @Param('projectId') projectId: string) {
    return { data: await this.hr.operational(auth(request), projectId) };
  }
}
