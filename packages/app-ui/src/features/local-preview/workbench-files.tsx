import { useEffect, useState } from 'react';
import type {
  LocalWorkbenchCapability,
  LocalWorkbenchDirectory,
  LocalWorkbenchFolder,
} from '@silverhand/client';
import { Button } from '@/components/ui/button';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  DocumentIcon,
  FileIcon,
  FolderIcon,
  FolderOpenIcon,
  GlobeIcon,
  RefreshIcon,
} from '@/icons';
import { t } from '@/lib/i18n';
import type { LocalPreview } from './local-preview-context';
import {
  previewFilename,
  previewSourceLocation,
  readPreviewSource,
  type PreviewFileContent,
  type PreviewFileResult,
  type PreviewFileSource,
} from './preview-file-content';
import { PreviewMarkdown } from './preview-markdown';

export const workbenchIconButton =
  'flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) text-text-secondary hover:bg-bg-hover focus-outline disabled:opacity-40';

interface TreeProps {
  workbench: LocalWorkbenchCapability;
  folder: LocalWorkbenchFolder;
  selectedPath?: string;
  revision: number;
  select(path: string, filename: string): void;
}

function Directory({ level, path, ...props }: TreeProps & { path: string; level: number }) {
  const [read, setRead] = useState<LocalWorkbenchDirectory | 'failed' | null>(null);
  const { workbench, folder, revision } = props;
  useEffect(() => {
    let current = true;
    void workbench.listDirectory(folder.id, path).then(
      (next) => {
        if (current) setRead(next);
      },
      () => {
        if (current) setRead('failed');
      },
    );
    return () => {
      current = false;
    };
  }, [workbench, folder.id, path, revision]);

  if (read === 'failed')
    return (
      <p role="alert" className="px-2 py-1.5 text-xs text-error">
        {t('messages.workbenchDirectoryFailed')}
      </p>
    );
  if (!read)
    return (
      <p role="status" className="px-2 py-1.5 text-xs text-text-muted">
        {t('messages.loading')}
      </p>
    );
  if (!read.entries.length)
    return (
      <p className="px-2 py-1.5 text-xs text-text-muted">{t('messages.workbenchEmptyFolder')}</p>
    );

  return (
    <ul>
      {read.entries.map((entry) => {
        const childPath = path ? path + '/' + entry.name : entry.name;
        return entry.kind === 'directory' ? (
          <FolderRow key={childPath} {...props} path={childPath} title={entry.name} level={level} />
        ) : (
          <li key={childPath}>
            <button
              type="button"
              title={childPath}
              aria-current={props.selectedPath === childPath ? 'true' : undefined}
              style={{ paddingInlineStart: 10 + level * 13 }}
              className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-(--control-radius) pr-1.5 text-left text-xs text-text-secondary hover:bg-bg-hover focus-outline aria-[current=true]:bg-accent-soft aria-[current=true]:font-medium aria-[current=true]:text-text-primary"
              onClick={() => props.select(childPath, entry.name)}
            >
              <FileIcon className="size-3.5 shrink-0" />
              <span className="truncate">{entry.name}</span>
            </button>
          </li>
        );
      })}
      {read.truncated && (
        <li className="px-2 py-1.5 text-xs text-text-muted">
          {t('messages.workbenchDirectoryTruncated')}
        </li>
      )}
    </ul>
  );
}

function FolderRow({
  path,
  title,
  level,
  ...props
}: TreeProps & { path: string; title: string; level: number }) {
  const [expanded, setExpanded] = useState(false);
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  const Folder = expanded ? FolderOpenIcon : FolderIcon;
  return (
    <li>
      <button
        type="button"
        title={path}
        aria-expanded={expanded}
        style={{ paddingInlineStart: 4 + level * 13 }}
        className="flex h-7 w-full min-w-0 items-center gap-1 rounded-(--control-radius) pr-1.5 text-left text-xs text-text-secondary hover:bg-bg-hover focus-outline"
        onClick={() => setExpanded(!expanded)}
      >
        <Chevron className="size-3 shrink-0 text-text-muted" />
        <Folder className="size-3.5 shrink-0" />
        <span className="truncate">{title}</span>
      </button>
      {expanded && <Directory {...props} path={path} level={level + 1} />}
    </li>
  );
}

export function WorkbenchFiles({ preview }: { preview: LocalPreview }) {
  const { capability, workbench, folder, file } = preview;
  const [revision, setRevision] = useState(0);
  const selectedPath =
    file?.kind === 'folder' && file.folderId === folder?.id ? file.relativePath : undefined;

  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border-subtle px-3">
        <span className="min-w-0 flex-1 truncate text-xs text-text-secondary" title={folder?.path}>
          {folder?.name ?? t('messages.workbenchFiles')}
        </span>
        {workbench && (
          <button
            type="button"
            className={workbenchIconButton}
            aria-label={t('messages.workbenchChooseFolder')}
            title={t('messages.workbenchChooseFolder')}
            onClick={() => void preview.chooseFolder()}
          >
            <FolderOpenIcon className="size-3.5" />
          </button>
        )}
        <button
          type="button"
          className={workbenchIconButton}
          aria-label={t('messages.openPreviewFile')}
          title={t('messages.openPreviewFile')}
          onClick={(event) => void preview.pickFile(event.currentTarget)}
        >
          <DocumentIcon className="size-3.5" />
        </button>
        <button
          type="button"
          className={workbenchIconButton}
          aria-label={t('messages.reloadPreviewFile')}
          title={t('messages.reloadPreviewFile')}
          onClick={() => setRevision((value) => value + 1)}
          disabled={!folder && !file}
        >
          <RefreshIcon className="size-3.5" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {folder && workbench && (
          <nav
            aria-label={t('messages.workbenchFileTree')}
            className="min-w-24 w-[36%] max-w-56 shrink-0 overflow-auto border-e border-border-subtle px-1.5 py-2"
          >
            <Directory
              key={folder.id}
              workbench={workbench}
              folder={folder}
              path=""
              level={0}
              revision={revision}
              selectedPath={selectedPath}
              select={preview.selectFolderFile}
            />
          </nav>
        )}
        {file ? (
          <WorkbenchDocument
            capability={capability}
            workbench={workbench}
            source={file}
            revision={revision}
            openHtml={preview.previewHtml}
          />
        ) : (
          <div className="m-auto flex min-w-0 flex-col items-center gap-2 px-4 text-center text-sm text-text-muted">
            {folder
              ? t('messages.workbenchSelectFile')
              : workbench && (
                  <Button size="sm" variant="outline" onClick={() => void preview.chooseFolder()}>
                    <FolderOpenIcon className="size-4" /> {t('messages.workbenchChooseFolder')}
                  </Button>
                )}
          </div>
        )}
      </div>
    </>
  );
}

function WorkbenchDocument({
  capability,
  workbench,
  source,
  revision,
  openHtml,
}: {
  capability: LocalPreview['capability'];
  workbench: LocalPreview['workbench'];
  source: PreviewFileSource;
  revision: number;
  openHtml: LocalPreview['previewHtml'];
}) {
  const [read, setRead] = useState<{
    source: PreviewFileSource;
    revision: number;
    value: PreviewFileResult;
  } | null>(null);
  useEffect(() => {
    let current = true;
    const publish = (value: PreviewFileResult) => {
      if (current) setRead({ source, revision, value });
    };
    void readPreviewSource(capability, workbench, source).then(publish, () =>
      publish({ state: 'failed' }),
    );
    return () => {
      current = false;
    };
  }, [capability, workbench, source, revision]);

  const result = read?.source === source && read.revision === revision ? read.value : null;
  return (
    <section
      className="flex min-w-0 flex-1 flex-col overflow-hidden"
      aria-label={previewFilename(source)}
    >
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border-subtle px-3 text-xs text-text-secondary">
        <span className="min-w-0 flex-1 truncate" title={previewSourceLocation(source)}>
          {source.kind === 'folder' ? source.relativePath : previewFilename(source)}
        </span>
        {result?.state === 'ready' && result.content.kind === 'html' && (
          <button
            type="button"
            className={workbenchIconButton}
            aria-label={t('messages.workbenchViewHtml')}
            title={t('messages.workbenchViewHtml')}
            onClick={() => openHtml(source)}
          >
            <GlobeIcon className="size-3.5" />
          </button>
        )}
      </div>
      {!result && (
        <p role="status" className="m-auto text-xs text-text-muted">
          {t('messages.loading')}
        </p>
      )}
      {result?.state === 'failed' && <PreviewFileError reason={result.reason} />}
      {result?.state === 'ready' && (
        <PreviewFileBody content={result.content} filename={previewFilename(source)} />
      )}
    </section>
  );
}

export function PreviewFileError({ reason }: { reason?: 'size' | 'format' }) {
  return (
    <p role="alert" className="m-auto px-4 text-center text-sm text-text-muted">
      {t(
        reason === 'size'
          ? 'messages.previewFileTooLarge'
          : reason === 'format'
            ? 'messages.unsupportedPreviewFile'
            : 'messages.openPreviewFileFailed',
      )}
    </p>
  );
}

function PreviewFileBody({ content, filename }: { content: PreviewFileContent; filename: string }) {
  if (content.kind === 'image') return <PreviewImage blob={content.blob} filename={filename} />;
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3">
      {content.kind === 'markdown' ? (
        <PreviewMarkdown text={content.text} />
      ) : (
        <pre className="whitespace-pre font-mono text-xs leading-relaxed">{content.text}</pre>
      )}
    </div>
  );
}

function PreviewImage({ blob, filename }: { blob: Blob; filename: string }) {
  const [image, setImage] = useState<{ blob: Blob; url: string } | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    setImage({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  const url = image?.blob === blob ? image.url : null;
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-4">
      {url && url === failedUrl ? (
        <PreviewFileError />
      ) : (
        url && (
          <img
            src={url}
            alt={filename}
            className="max-h-full max-w-full object-contain"
            onError={() => setFailedUrl(url)}
          />
        )
      )}
    </div>
  );
}
