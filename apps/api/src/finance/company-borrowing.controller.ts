import { Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Req, StreamableFile, UnprocessableEntityException, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';

import { AuthGuard } from '../auth/auth.guard';
import { AuthenticatedRequest } from '../auth/auth.types';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { RequirePermissions } from '../authorization/permissions.decorator';
import type { UploadedDocumentFile } from '../documents/document-policy.service';
import { DocumentUploadCleanupInterceptor, documentUploadLimits, documentUploadStorage } from '../documents/document-upload-storage';
import { borrowingActions, borrowingCommand, borrowingInput, type BorrowingAction } from './company-borrowing-contract';
import { CompanyBorrowingService } from './company-borrowing.service';
import { stepContext as context } from './finance-step';
import { financeObject, financeUuid } from './finance-validation';

const uuid = () => new ParseUUIDPipe({ version: '4' });

// The service enforces the exact permission for each step.
@Controller('finance/borrowings')
export class CompanyBorrowingController {
  constructor(private readonly service: CompanyBorrowingService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.borrowing.view')
  async list(@Req() r: AuthenticatedRequest) {
    return { data: await this.service.list(context(r).auth) };
  }
  @Post()
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.borrowing.view', 'finance.borrowing.prepare')
  async create(@Req() r: AuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.service.create(context(r), borrowingInput(financeObject(body))) };
  }
  @Get('files')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.borrowing.view', 'documents.document.view')
  async files(@Req() r: AuthenticatedRequest) {
    return { data: await this.service.files(context(r).auth) };
  }
  @Post('files')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.borrowing.view', 'documents.document.view', 'documents.document.upload')
  @UseInterceptors(FileInterceptor('file', { limits: documentUploadLimits(), storage: documentUploadStorage() }), new DocumentUploadCleanupInterceptor())
  async upload(@Req() r: AuthenticatedRequest, @UploadedFile() file: UploadedDocumentFile | undefined, @Body() body: unknown) {
    if (!file) throw new UnprocessableEntityException({ code: 'DOCUMENT_FILE_REQUIRED', detail: 'A document file is required.' });
    return { data: await this.service.upload(context(r), financeUuid(financeObject(body), 'documentTypeId')!, file) };
  }
  @Get('files/:documentId/download')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(AuthGuard, PermissionGuard)
  @RequirePermissions('finance.borrowing.view', 'documents.document.view')
  async download(@Req() r: AuthenticatedRequest, @Param('documentId', uuid()) documentId: string) {
    const file = await this.service.download(context(r).auth, documentId);
    return new StreamableFile(file.bytes, { type: file.mimeType, length: file.bytes.length, disposition: "attachment; filename*=UTF-8''" + encodeURIComponent(file.fileName) });
  }
  @Post(':id/:action')
  @UseGuards(AuthGuard, CsrfGuard, PermissionGuard)
  @RequirePermissions('finance.borrowing.view')
  async command(@Req() r: AuthenticatedRequest, @Param('id', uuid()) id: string, @Param('action') name: string, @Body() body: unknown) {
    const action = name.toUpperCase();
    if (!/^[a-z]+$/.test(name) || !Object.hasOwn(borrowingActions, action)) throw new NotFoundException();
    return { data: await this.service.command(context(r), id, action as BorrowingAction, borrowingCommand(action as BorrowingAction, financeObject(body))) };
  }
}
