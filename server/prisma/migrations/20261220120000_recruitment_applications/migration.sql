-- CreateEnum
CREATE TYPE "RecruitmentStatus" AS ENUM ('SUBMITTED', 'NEXT_STAGE', 'SELECTED', 'REJECTED');

-- CreateTable
CREATE TABLE "RecruitmentForm" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "closingMessage" TEXT NOT NULL DEFAULT '',
    "schema" JSONB NOT NULL,
    "publicToken" TEXT NOT NULL,
    "templateKey" TEXT,
    "createdByType" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "RecruitmentForm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecruitmentFormView" (
    "formId" TEXT NOT NULL,
    "viewerKey" TEXT NOT NULL,
    "lastViewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecruitmentFormView_pkey" PRIMARY KEY ("formId","viewerKey")
);

-- CreateTable
CREATE TABLE "RecruitmentResponse" (
    "id" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "status" "RecruitmentStatus" NOT NULL DEFAULT 'SUBMITTED',
    "answers" JSONB NOT NULL,
    "schemaSnapshot" JSONB NOT NULL,
    "name" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "listExtra" TEXT,
    "ipHash" TEXT,
    "userAgent" TEXT,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "statusChangedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecruitmentResponse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecruitmentUniqueValue" (
    "id" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "responseId" TEXT NOT NULL,

    CONSTRAINT "RecruitmentUniqueValue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecruitmentResponseEvent" (
    "id" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "responseId" TEXT,
    "kind" TEXT NOT NULL,
    "fromStatus" "RecruitmentStatus",
    "toStatus" "RecruitmentStatus",
    "note" TEXT,
    "fileId" TEXT,
    "actorType" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecruitmentResponseEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecruitmentFile" (
    "id" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "responseId" TEXT,
    "questionId" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "uploadSecretHash" TEXT NOT NULL,
    "ipHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecruitmentFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RecruitmentForm_publicToken_key" ON "RecruitmentForm"("publicToken");

-- CreateIndex
CREATE INDEX "RecruitmentForm_workspaceId_deletedAt_idx" ON "RecruitmentForm"("workspaceId", "deletedAt");

-- CreateIndex
CREATE INDEX "RecruitmentForm_deletedAt_idx" ON "RecruitmentForm"("deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RecruitmentResponse_reference_key" ON "RecruitmentResponse"("reference");

-- CreateIndex
CREATE INDEX "RecruitmentResponse_formId_status_idx" ON "RecruitmentResponse"("formId", "status");

-- CreateIndex
CREATE INDEX "RecruitmentResponse_formId_submittedAt_idx" ON "RecruitmentResponse"("formId", "submittedAt");

-- CreateIndex
CREATE INDEX "RecruitmentResponse_workspaceId_idx" ON "RecruitmentResponse"("workspaceId");

-- CreateIndex
CREATE INDEX "RecruitmentUniqueValue_responseId_idx" ON "RecruitmentUniqueValue"("responseId");

-- CreateIndex
CREATE UNIQUE INDEX "RecruitmentUniqueValue_formId_questionId_keyHash_key" ON "RecruitmentUniqueValue"("formId", "questionId", "keyHash");

-- CreateIndex
CREATE INDEX "RecruitmentResponseEvent_responseId_at_idx" ON "RecruitmentResponseEvent"("responseId", "at");

-- CreateIndex
CREATE INDEX "RecruitmentResponseEvent_formId_at_idx" ON "RecruitmentResponseEvent"("formId", "at");

-- CreateIndex
CREATE INDEX "RecruitmentFile_responseId_idx" ON "RecruitmentFile"("responseId");

-- CreateIndex
CREATE INDEX "RecruitmentFile_formId_responseId_idx" ON "RecruitmentFile"("formId", "responseId");

-- CreateIndex
CREATE INDEX "RecruitmentFile_responseId_createdAt_idx" ON "RecruitmentFile"("responseId", "createdAt");

-- AddForeignKey
ALTER TABLE "RecruitmentFormView" ADD CONSTRAINT "RecruitmentFormView_formId_fkey" FOREIGN KEY ("formId") REFERENCES "RecruitmentForm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecruitmentResponse" ADD CONSTRAINT "RecruitmentResponse_formId_fkey" FOREIGN KEY ("formId") REFERENCES "RecruitmentForm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecruitmentUniqueValue" ADD CONSTRAINT "RecruitmentUniqueValue_responseId_fkey" FOREIGN KEY ("responseId") REFERENCES "RecruitmentResponse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecruitmentResponseEvent" ADD CONSTRAINT "RecruitmentResponseEvent_responseId_fkey" FOREIGN KEY ("responseId") REFERENCES "RecruitmentResponse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecruitmentFile" ADD CONSTRAINT "RecruitmentFile_formId_fkey" FOREIGN KEY ("formId") REFERENCES "RecruitmentForm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecruitmentFile" ADD CONSTRAINT "RecruitmentFile_responseId_fkey" FOREIGN KEY ("responseId") REFERENCES "RecruitmentResponse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

