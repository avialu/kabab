import { useState, useRef, useEffect } from "react";
import type { Socket } from "socket.io-client";
import { RoomState } from "../hooks/useGameState";
import { Button } from "./ui";
import { ConfirmModal } from "./ConfirmModal";
import { getDeckShortfall } from "../utils/imageConstants";
import { useImageUpload } from "../hooks/useImageUpload";
import { UploadStatus } from "./UploadStatus";

interface DeckUploaderProps {
  roomState: RoomState;
  playerId: string;
  socket?: Socket | null; // Optional socket for retry support
  onUpload: (imageData: string) => void;
  onDelete: (imageId: string) => void;
  onSetAllowPlayerUploads: (allow: boolean) => void;
  t: (key: string, values?: Record<string, string | number>) => string;
}

export function DeckUploader({
  roomState,
  playerId,
  socket,
  onUpload,
  onDelete,
  onSetAllowPlayerUploads,
  t,
}: DeckUploaderProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const [isMobile, setIsMobile] = useState(false);
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: "",
    message: "",
    onConfirm: () => {},
  });

  // Detect mobile device - only use screen width, not touch capability
  // (Touchscreen laptops should still see desktop layout)
  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(window.innerWidth <= 768);
    };
    checkMobile();
    window.addEventListener("resize", checkMobile);
    return () => window.removeEventListener("resize", checkMobile);
  }, []);

  const myPlayer = roomState.players.find((p) => p.id === playerId);
  const isAdmin = myPlayer?.isAdmin || false;
  const myImages = roomState.deckImages.filter(
    (img) => img.uploadedBy === playerId
  );
  // Admins can always upload. Players and spectators can upload if admin allows it.
  const canUpload = isAdmin || roomState.allowPlayerUploads;

  const upload = useImageUpload({ socket, fallbackUpload: onUpload });
  const uploading = upload.busy;
  const isProcessing = upload.busy;

  const handleFileSelect = upload.handleChange;

  const handleDeleteAll = async () => {
    if (myImages.length === 0) return;

    setConfirmModal({
      isOpen: true,
      title: t("deckUploader.deleteAllImages"),
      message: t("deckUploader.deleteAllConfirm", { count: myImages.length }),
      onConfirm: () => {
        if (socket) socket.emit("deleteMyImages");
        else myImages.forEach((img) => onDelete(img.id)); // demo mode
      },
    });
  };

  const { fromBase, stillMissing } = getDeckShortfall(roomState);
  const needMore = stillMissing;
  const isReady = stillMissing === 0;

  return (
    <div className="deck-uploader">
      <div className="upload-section">
        {/* Stats Cards - Clear visual display */}
        <div className="deck-stats-grid">
          {/* My Images */}
          <div className="deck-stat-card">
            <div className="deck-stat-title">{t("deckUploader.myImages")}</div>
            <div 
              className="deck-stat-value"
              style={{
                color: myImages.length >= 25 && myImages.length <= 35 
                  ? '#2ecc71' // Green for optimal range
                  : undefined
              }}
            >
              {myImages.length}
            </div>
            <div className="deck-stat-subtitle" style={{ color: '#f39c12' }}>
              {t("deckUploader.maxImages")}
            </div>
          </div>

          {/* Total Deck */}
          <div
            className={`deck-stat-card ${
              isReady ? "deck-stat-ready" : "deck-stat-warning"
            }`}
          >
            <div className="deck-stat-title">{t("deckUploader.allImages")}</div>
            <div className="deck-stat-value">{roomState.deckSize}</div>
            <div className="deck-stat-subtitle">
              {isReady
                ? t("status.readyToStart")
                : t("deckUploader.needMore", { count: needMore })}
            </div>
            {fromBase > 0 && (
              <div className="deck-stat-subtitle" style={{ opacity: 0.8 }}>
                {t("deckUploader.fromBaseDeck", { count: fromBase })}
              </div>
            )}
          </div>

          {/* Players */}
          <div
            className={`deck-stat-card ${
              roomState.players.length >= 3 ? "" : "deck-stat-warning"
            }`}
          >
            <div className="deck-stat-title">{t("common.players")}</div>
            <div className="deck-stat-value">{roomState.players.length}</div>
            <div className="deck-stat-subtitle">{t("deckUploader.minPlayers")}</div>
          </div>
        </div>

        {/* Admin Toggle */}
        {isAdmin && (
          <div className="admin-toggle-inline">
            <label className="toggle-label-inline">
              <input
                type="checkbox"
                checked={roomState.allowPlayerUploads}
                onChange={(e) => onSetAllowPlayerUploads(e.target.checked)}
                className="toggle-checkbox-small"
              />
              <span className="toggle-text-small">
                {roomState.allowPlayerUploads
                  ? `🔓 ${t("deckUploader.playersCanUpload")}`
                  : `🔒 ${t("deckUploader.onlyAdminUploads")}`}
              </span>
            </label>
          </div>
        )}

        {/* File input for multiple images */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          onChange={handleFileSelect}
          disabled={uploading || myImages.length >= 200 || !canUpload}
          style={{ display: "none" }}
          id={`file-input-${playerId}`}
        />

        {/* Folder input */}
        <input
          ref={folderInputRef}
          type="file"
          accept="image/*"
          // @ts-ignore - webkitdirectory is not in TS types but widely supported
          webkitdirectory=""
          directory=""
          onChange={handleFileSelect}
          disabled={uploading || myImages.length >= 200 || !canUpload}
          style={{ display: "none" }}
          id={`folder-input-${playerId}`}
        />

        <div className="upload-buttons">
          <Button
            onClick={() => upload.pick(fileInputRef.current, 200 - myImages.length)}
            disabled={
              uploading || isProcessing || myImages.length >= 200 || !canUpload
            }
            className="btn-upload"
            title={t("deckUploader.selectFiles")}
          >
            {isProcessing || uploading ? (
              <>
                <span className="btn-icon">⏳</span>
                <span>
                  {t("deckUploader.uploading")}
                </span>
              </>
            ) : (
              <>
                <span className="btn-icon">📁</span>
                <span>{t("deckUploader.uploadImages")}</span>
              </>
            )}
          </Button>

          {!isMobile && (
            <Button
              onClick={() => upload.pick(folderInputRef.current, 200 - myImages.length)}
              disabled={
                uploading ||
                isProcessing ||
                myImages.length >= 200 ||
                !canUpload
              }
              className="btn-upload"
              title={t("deckUploader.selectFolder")}
            >
              {isProcessing || uploading ? (
                <>
                  <span className="btn-icon">⏳</span>
                  <span>
                    {t("deckUploader.uploading")}
                  </span>
                </>
              ) : (
                <>
                  <span className="btn-icon">📂</span>
                  <span>{t("deckUploader.uploadFolder")}</span>
                </>
              )}
            </Button>
          )}
        </div>

        {!canUpload && !isAdmin && (
          <p className="upload-disabled-message">
            🔒 {t("deckUploader.onlyHostCanUpload")}
          </p>
        )}

        <UploadStatus state={upload.state} onDismiss={upload.dismiss} t={t} />
      </div>

      {/* Images Grid Section */}
      {myImages.length > 0 && (
        <div className="images-actions">
          <Button
            onClick={handleDeleteAll}
            className="btn-delete-all"
            title={t("deckUploader.deleteAllImages")}
          >
            <span className="btn-icon">🗑️</span>
            <span>
              {t("deckUploader.deleteAll", { count: myImages.length })}
            </span>
          </Button>
        </div>
      )}

      <div className="deck-images-container">
        {myImages.length === 0 ? (
          <div className="no-images-message">
            <span className="empty-icon">🖼️</span>
            <p>{t("deckUploader.noImagesYet")}</p>
          </div>
        ) : (
          <div className="images-preview-grid">
            {myImages.map((img) => (
              <div key={img.id} className="image-preview-card">
                {img.imageData ? (
                  <img
                    src={img.imageData}
                    loading="lazy"
                    decoding="async"
                    alt={t("deckUploader.uploadedImage")}
                    className="preview-image"
                  />
                ) : (
                  <div className="preview-placeholder">
                    <span className="placeholder-icon">🖼️</span>
                  </div>
                )}
                <Button
                  onClick={() => onDelete(img.id)}
                  className="x-button preview-delete-btn"
                  title={t("deckUploader.deleteImageTitle")}
                >
                  ×
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
      <ConfirmModal
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        message={confirmModal.message}
        confirmText={t("common.confirm")}
        cancelText={t("common.cancel")}
        confirmVariant="success"
        onConfirm={confirmModal.onConfirm}
        onCancel={() => setConfirmModal({ ...confirmModal, isOpen: false })}
      />
    </div>
  );
}
