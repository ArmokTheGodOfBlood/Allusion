import { shell } from 'electron';
import { autorun, reaction } from 'mobx';
import { observer } from 'mobx-react-lite';
import SysPath from 'path';
import React, { useEffect, useMemo, useRef } from 'react';

import { encodeFilePath } from 'common/fs';
import { Button, IconSet, Split } from 'widgets';
import { useStore } from '../../../contexts/StoreContext';
import { ClientFile } from '../../../entities/File';
import { useAction, useComputed } from '../../../hooks/mobx';
import { usePromise } from '../../../hooks/usePromise';
import { UpscaleMode } from '../../../stores/UiStore';
import Inspector from '../../Inspector';
import { CommandDispatcher } from '../Commands';
import ZoomPan, { CONTAINER_DEFAULT_STYLE, SlideTransform } from '../SlideMode/ZoomPan';
import { ContentRect } from '../utils';
import { Vec2, createDimension, createTransform } from './utils';

const SlideMode = observer(({ contentRect }: { contentRect: ContentRect }) => {
  const { uiStore } = useStore();
  const isInspectorOpen = uiStore.isInspectorOpen;
  const inspectorWidth = uiStore.inspectorWidth;
  const contentWidth = contentRect.width - (isInspectorOpen ? inspectorWidth : 0);
  const contentHeight = contentRect.height;

  return (
    <Split
      id="slide-mode"
      className={uiStore.isSlideMode ? 'fade-in' : 'fade-out'}
      primary={<Inspector />}
      secondary={<SlideView width={contentWidth} height={contentHeight} />}
      axis="vertical"
      align="right"
      splitPoint={inspectorWidth}
      isExpanded={isInspectorOpen}
      onMove={uiStore.moveInspectorSplitter}
    />
  );
});

interface SlideViewProps {
  width: number;
  height: number;
}

const SlideView = observer(({ width, height }: SlideViewProps) => {
  const { uiStore, fileStore, imageLoader, isPreviewWindow } = useStore();
  const file = uiStore.firstFileInView;
  const eventManager = useMemo(() => (file ? new CommandDispatcher(file) : undefined), [file]);
  const isFirst = useComputed(() => uiStore.firstItem === 0);
  const isLast = useComputed(() => uiStore.firstItem === fileStore.fileList.length - 1);
  const zoomPanRef = useRef<ZoomPan>(null);

  useEffect(() => {
    if (isPreviewWindow || !uiStore.isSlideMode || !file) return;
    if (uiStore.fitMode === 'width') zoomPanRef.current?.fitToWidth();
    else zoomPanRef.current?.fitToHeight();
  }, [file?.id, isPreviewWindow, uiStore.fitMode, uiStore.isSlideMode]);

  // Go to the first selected image on load
  useEffect(() => {
    return reaction(
      () => uiStore.firstSelectedFile?.id,
      (id, _, reaction) => {
        if (id !== undefined) {
          const index = fileStore.getIndex(id);
          uiStore.setFirstItem(index);

          // Also, select only this file: makes more sense for the TagEditor overlay: shows tags on selected images
          if (index !== undefined) {
            uiStore.selectFile(fileStore.fileList[index], true);
          }

          reaction.dispose();
        }
      },
      { fireImmediately: true },
    );
  }, [fileStore, uiStore]);

  // Go back to previous view when pressing the back button (mouse button 5)
  useEffect(() => {
    // Push a dummy state, so that a pop-state event can be activated
    // TODO: would be nice to also open SlideMode again when pressing forward button: actually store the open image in the window.location?
    history.pushState(null, document.title, location.href);
    const popStateHandler = uiStore.disableSlideMode;
    window.addEventListener('popstate', popStateHandler);
    return () => window.removeEventListener('popstate', popStateHandler);
  }, [uiStore]);

  const decrImgIndex = useAction(() => {
    const index = Math.max(0, uiStore.firstItem - 1);
    uiStore.setFirstItem(index);

    // Select only this file: TagEditor overlay shows tags on selected images
    uiStore.selectFile(fileStore.fileList[index], true);
  });
  const incrImgIndex = useAction(() => {
    const index = Math.min(uiStore.firstItem + 1, fileStore.fileList.length - 1);
    uiStore.setFirstItem();
    uiStore.selectFile(fileStore.fileList[index], true);
  });

  // Detect left/right arrow keys to scroll between images. Top/down is already handled in the layout that's open in the background
  useEffect(() => {
    const handleUserKeyPress = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') {
        decrImgIndex();
        event.stopPropagation();
      } else if (event.key === 'ArrowRight') {
        incrImgIndex();
        event.stopPropagation();
      } else if (event.key === 'Escape' || event.key === 'Backspace') {
        if (event.target instanceof HTMLInputElement) {
          return;
        }
        uiStore.disableSlideMode();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', handleUserKeyPress);
    return () => {
      window.removeEventListener('keydown', handleUserKeyPress);
    };
  }, [decrImgIndex, incrImgIndex, uiStore]);

  // Preload next and previous image for better UX
  useEffect(() => {
    let isEffectRunning = true;
    const dispose = autorun(() => {
      if (!isLast.get() && uiStore.firstItem + 1 < fileStore.fileList.length) {
        const nextImg = new Image();
        const nextFile = fileStore.fileList[uiStore.firstItem + 1];
        imageLoader
          .getImageSrc(nextFile)
          .then((src) => isEffectRunning && src && (nextImg.src = encodeFilePath(src)));
      }
      if (!isFirst.get() && fileStore.fileList.length > 0) {
        const prevImg = new Image();
        const prevFile = fileStore.fileList[uiStore.firstItem - 1];
        imageLoader
          .getImageSrc(prevFile)
          .then((src) => isEffectRunning && src && (prevImg.src = encodeFilePath(src)));
      }
    });
    return () => {
      isEffectRunning = false;
      dispose();
    };
  }, [fileStore, isFirst, isLast, uiStore, imageLoader]);

  const transitionStart: SlideTransform | undefined = useMemo(() => {
    if (!file) {
      return undefined;
    }
    const thumbEl = document.querySelector(`[data-file-id="${file.id}"]`);
    const container = document.querySelector('#gallery-content');
    if (thumbEl && container) {
      const thumbElRect = thumbEl.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      return createTransform(
        thumbElRect.top - containerRect.top,
        thumbElRect.left - containerRect.left,
        thumbElRect.height / file.height,
      );
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.id]);

  return (
    <div
      id="zoomable-image"
      style={{ width, height, position: 'relative' }}
      onClick={(event) => {
        if (isPreviewWindow || !file || (event.target instanceof Element && event.target.closest('button'))) {
          return;
        }
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left + bounds.width / 2) {
          decrImgIndex();
        } else {
          incrImgIndex();
        }
      }}
      onContextMenu={eventManager?.showSlideContextMenu}
      onDrop={eventManager?.drop}
      tabIndex={-1}
    >
      {file && (
        <ZoomableImage
          key={file.id}
          file={file}
          thumbnailSrc={file.thumbnailPath}
          width={width}
          height={height}
          transitionStart={transitionStart}
          transitionEnd={uiStore.isSlideMode ? undefined : transitionStart}
          onClose={uiStore.disableSlideMode}
          upscaleMode={uiStore.upscaleMode}
          zoomPanRef={zoomPanRef}
        />
      )}
      {!isPreviewWindow && file && (
        <div style={{ position: 'absolute', top: 12, right: 12, zIndex: 2, display: 'flex', gap: 6 }}>
          <Button
            text="Fit width"
            onClick={() => {
              uiStore.setFitMode('width');
              zoomPanRef.current?.fitToWidth();
            }}
          />
          <Button
            text="Fit height"
            onClick={() => {
              uiStore.setFitMode('height');
              zoomPanRef.current?.fitToHeight();
            }}
          />
        </div>
      )}
    </div>
  );
});

interface ZoomableImageProps {
  file: ClientFile;
  thumbnailSrc: string;
  width: number;
  height: number;
  transitionStart?: SlideTransform;
  transitionEnd?: SlideTransform;
  onClose: () => void;
  upscaleMode: UpscaleMode;
  zoomPanRef: React.RefObject<ZoomPan>;
}

const ZoomableImage: React.FC<ZoomableImageProps> = ({
  file,
  thumbnailSrc,
  width,
  height,
  transitionStart,
  transitionEnd,
  onClose,
  upscaleMode,
  zoomPanRef,
}: ZoomableImageProps) => {
  const { imageLoader } = useStore();
  const { absolutePath, width: imgWidth, height: imgHeight } = file;
  // Image src can be set asynchronously: keep track of it in a state
  // Needed for image formats not natively supported by the browser (e.g. tiff): will be converted to another format
  const source = usePromise(file, thumbnailSrc, async (file, thumbnailPath) => {
    const src = await imageLoader.getImageSrc(file);
    return src ?? thumbnailPath;
  });

  const image = usePromise(
    source,
    absolutePath,
    thumbnailSrc,
    imgWidth,
    imgHeight,
    async (source, absolutePath, thumbnailSrc, imgWidth, imgHeight) => {
      if (source.tag === 'ready') {
        if ('ok' in source.value) {
          const src = source.value.ok;
          const dimension = await new Promise<{ src: string; dimension: Vec2 }>(
            (resolve, reject) => {
              const img = new Image();
              img.onload = function (this: any) {
                // TODO: would be better to resolve once transition is complete: for large resolution images, the transition freezes for ~.4s bc of a re-paint task when the image changes
                resolve({
                  src,
                  dimension: createDimension(this.naturalWidth, this.naturalHeight),
                });
              };
              img.onerror = reject;
              img.src = encodeFilePath(src);
            },
          );
          return dimension;
        } else {
          throw source.value.err;
        }
      } else {
        return {
          src: thumbnailSrc || absolutePath,
          dimension: createDimension(imgWidth, imgHeight),
        };
      }
    },
  );

  if (image.tag === 'ready' && 'err' in image.value) {
    return <ImageFallback error={image.value.err} absolutePath={absolutePath} />;
  } else {
    const { src, dimension } =
      image.tag === 'ready' && 'ok' in image.value
        ? image.value.ok
        : {
            src: thumbnailSrc || absolutePath,
            dimension: createDimension(imgWidth, imgHeight),
          };
    const minScale = Math.min(0.1, Math.min(width / dimension[0], height / dimension[1]));
    return (
      <ZoomPan
        ref={zoomPanRef}
        position="center"
        initialScale="auto"
        doubleTapBehavior="zoomOrReset"
        imageDimension={dimension}
        containerDimension={createDimension(width, height)}
        minScale={minScale}
        maxScale={5}
        transitionStart={transitionStart}
        transitionEnd={transitionEnd}
        onClose={onClose}
        upscaleMode={upscaleMode}
      >
        {(props) => (
          <img
            {...props}
            src={encodeFilePath(src)}
            width={dimension[0]}
            height={dimension[1]}
            alt=""
          />
        )}
      </ZoomPan>
    );
  }
};

export default SlideMode;

interface ImageFallbackProps {
  error: any;
  absolutePath: string;
}

const ImageFallback = ({ error, absolutePath }: ImageFallbackProps) => {
  return (
    <div style={CONTAINER_DEFAULT_STYLE} className="image-fallback">
      <div style={{ maxHeight: 360, maxWidth: 360 }} className="image-error" />
      <br />
      <span>Could not load {error ? '' : 'full '}image </span>
      <pre
        title={absolutePath}
        style={{ maxWidth: '40ch', overflow: 'hidden', textOverflow: 'ellipsis' }}
      >
        {SysPath.basename(absolutePath)}
      </pre>
      <Button
        onClick={() =>
          shell
            .openExternal(encodeFilePath(absolutePath))
            .catch((e) => console.error(e, absolutePath))
        }
        text="Open in external application"
      />
    </div>
  );
};
