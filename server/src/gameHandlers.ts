import { GameManager } from "./game/GameManager.js";
import { rateLimitConfig } from "./config/index.js";
import {
  joinSchema,
  adminSetWinTargetSchema,
  uploadImageSchema,
  deleteImageSchema,
  storytellerSubmitSchema,
  playerSubmitCardSchema,
  playerVoteSchema,
  changeNameSchema,
  kickPlayerSchema,
  promotePlayerSchema,
  reconnectSchema,
  joinSpectatorSchema,
  adminSetAllowPlayerUploadsSchema,
  uploadTokenImageSchema,
  setBoardBackgroundSchema,
  setBoardPatternSchema,
  adminSetLanguageSchema,
  adminSetSoundEnabledSchema,
} from "./utils/validation.js";
import {
  GameError,
  ValidationError,
  PermissionError,
  RateLimitError,
  ErrorSeverity,
  getErrorMessage,
} from "./utils/errors.js";
import { logger } from "./utils/logger.js";

/**
 * Transport-agnostic game event handlers.
 *
 * Works with a Socket.IO server (local/LAN mode, see server.ts) and with the
 * plain-WebSocket adapter used by the Cloudflare Durable Object (worker/).
 */
export interface GameSocket {
  id: string;
  /** Per-connection data. `isHost === false` means this connection may not become admin. */
  data?: { isHost?: boolean } & Record<string, unknown>;
  on(event: string, handler: (data?: any) => void): unknown;
  emit(event: string, data?: unknown): unknown;
  disconnect(close?: boolean): unknown;
}

export interface GameIo {
  on(event: "connection", handler: (socket: any) => void): unknown;
  emit(event: string, data?: unknown): unknown;
  to(socketId: string): { emit(event: string, data?: unknown): unknown };
  sockets: { sockets: { get(socketId: string): GameSocket | undefined } };
}

export interface GameHandlerOptions {
  /** Add extra fields to every room state sent to clients */
  decorateRoomState?: (roomState: ReturnType<GameManager["getRoomState"]>) => void;
}

export function attachGameHandlers(
  io: GameIo,
  gameManager: GameManager,
  getServerUrl: () => string,
  options: GameHandlerOptions = {}
) {

  // Map socket.id to clientId
  const socketToClient = new Map<string, string>();

  // Secret each socket presented, to tell apart sockets using the same clientId
  const socketSecrets = new Map<string, string | undefined>();

  /**
   * Let a socket act as this clientId. Client ids are visible to everyone in
   * the room, so a player's seat also needs the secret their browser sent when
   * it joined. Seats without one (saved before secrets existed) take the first
   * secret they get.
   */
  function claimClientId(socketId: string, clientId: string, secret?: string): void {
    const player = gameManager.getPlayer(clientId);
    if (player?.secret && player.secret !== secret) {
      throw new PermissionError("This seat belongs to another player");
    }
    if (player && secret) player.secret = secret;
    if (player) {
      // Someone may have registered this id while the seat was empty
      for (const [otherId, otherClient] of socketToClient.entries()) {
        if (otherClient === clientId && socketSecrets.get(otherId) !== secret) {
          socketToClient.delete(otherId);
        }
      }
    }
    socketSecrets.set(socketId, secret);
    socketToClient.set(socketId, clientId);
  }

  function isClientConnected(clientId: string): boolean {
    for (const id of socketToClient.values()) if (id === clientId) return true;
    return false;
  }

  // Disconnect grace period timers - gives players 5 seconds to reconnect
  const disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const DISCONNECT_GRACE_PERIOD = 5000; // 5 seconds
  // The admin (usually the host) gets much longer: phones lock, apps get
  // backgrounded, and losing the admin role mid-game is very disruptive.
  const ADMIN_DISCONNECT_GRACE_PERIOD = 2 * 60 * 1000; // 2 minutes
  // Who lost the admin role only because they were away (gets it back on return)
  let adminAutoTransferredFrom: string | null = null;
  function restoreAdminIfReturning(clientId: string): void {
    if (adminAutoTransferredFrom === clientId) {
      adminAutoTransferredFrom = null;
      gameManager.restoreAdmin(clientId);
    }
  }

  // Recent upload ids -> card id, so a retried upload is not added twice
  const recentUploads = new Map<string, string>();
  const MAX_RECENT_UPLOADS = 2000;

  // Server-side phase timer - auto-advances game when timer expires
  let phaseTimer: ReturnType<typeof setTimeout> | null = null;

  function clearPhaseTimer(): void {
    if (phaseTimer) {
      clearTimeout(phaseTimer);
      phaseTimer = null;
    }
  }

  function startPhaseTimer(durationSeconds: number, phase: string): void {
    clearPhaseTimer();

    // Add 1 second buffer to allow client-side timers to fire first
    const timeoutMs = (durationSeconds + 1) * 1000;

    phaseTimer = setTimeout(() => {
      logger.info("Phase timer expired", { phase });

      try {
        let advanced = false;

        if (phase === "STORYTELLER_CHOICE") {
          advanced = gameManager.autoSubmitStoryteller();
          if (advanced) {
            logger.info("Auto-submitted for storyteller");
            // Start timer for next phase
            startPhaseTimer(
              gameManager.getRoomState().phaseDuration || 30,
              "PLAYERS_CHOICE"
            );
          }
        } else if (phase === "PLAYERS_CHOICE") {
          advanced = gameManager.autoSubmitPlayers();
          if (advanced) {
            logger.info("Auto-submitted for players, advancing to voting");
            // Start timer for voting phase
            startPhaseTimer(
              gameManager.getRoomState().phaseDuration || 30,
              "VOTING"
            );
          }
        } else if (phase === "VOTING") {
          advanced = gameManager.autoVotePlayers();
          if (advanced) {
            logger.info("Auto-voted for players, advancing to reveal");
            // Start timer for reveal phase
            startPhaseTimer(
              gameManager.getRoomState().phaseDuration || 30,
              "REVEAL"
            );
          }
        } else if (phase === "REVEAL") {
          // Auto-advance to next round when reveal timer expires
          gameManager.autoAdvanceFromReveal();
          advanced = true;
          logger.info("Auto-advanced from reveal to next round");
          // Start timer for next storyteller phase
          const roomState = gameManager.getRoomState();
          if (
            roomState.phaseDuration &&
            roomState.phase === "STORYTELLER_CHOICE"
          ) {
            startPhaseTimer(roomState.phaseDuration, "STORYTELLER_CHOICE");
          } else {
            clearPhaseTimer(); // Game ended
          }
        }

        if (advanced) {
          // Send updated state to all clients
          broadcastRoomState();
          for (const [socketId, cId] of socketToClient.entries()) {
            sendPlayerState(socketId, cId);
          }
          io.emit("phaseChanged", { phase: gameManager.getCurrentPhase() });
        }
      } catch (error) {
        logger.error("Error in phase timer handler", { error, phase });
      }
    }, timeoutMs);

    logger.debug("Started phase timer", { phase, durationSeconds });
  }

  /**
   * After players were removed (kicked, left, cleaned up) the round may have
   * moved on by itself: everyone still here had already chosen/voted, or the
   * storyteller was the one who left. Tell everyone and restart the timer.
   */
  function syncAfterPlayersRemoved(prevPhase: string, prevStoryteller: string | null): void {
    const roomState = gameManager.getRoomState();
    if (roomState.phase === prevPhase && roomState.storytellerId === prevStoryteller) return;
    io.emit("phaseChanged", { phase: roomState.phase });
    for (const [socketId, cId] of socketToClient.entries()) {
      sendPlayerState(socketId, cId);
    }
    if (
      roomState.phaseDuration &&
      (roomState.phase === "STORYTELLER_CHOICE" ||
        roomState.phase === "PLAYERS_CHOICE" ||
        roomState.phase === "VOTING" ||
        roomState.phase === "REVEAL")
    ) {
      startPhaseTimer(roomState.phaseDuration, roomState.phase);
    }
  }

  // Socket event rate limiting (per socket)
  const socketEventCounts = new Map<
    string,
    { count: number; resetTime: number }
  >();

  // Track last rate limit warning per socket to avoid spam
  const lastRateLimitWarning = new Map<string, number>();
  const RATE_LIMIT_WARNING_COOLDOWN = 5000; // Only log once per 5 seconds per socket

  function checkSocketRateLimit(socketId: string): boolean {
    const now = Date.now();
    const record = socketEventCounts.get(socketId);

    if (!record || now > record.resetTime) {
      socketEventCounts.set(socketId, {
        count: 1,
        resetTime: now + rateLimitConfig.socketWindowMs,
      });
      return true;
    }

    if (record.count >= rateLimitConfig.socketMax) {
      return false;
    }

    record.count++;
    return true;
  }

  // Helper: Validate client is registered (middleware pattern with async support + rate limiting)
  type SocketCallback = (clientId: string) => void | Promise<void>;

  async function withClientId(
    socket: any,
    callback: SocketCallback
  ): Promise<void> {
    // Check rate limit first
    if (!checkSocketRateLimit(socket.id)) {
      const error = new RateLimitError(
        "Too many requests. Please slow down.",
        10
      );
      socket.emit("error", error.toJSON());

      // Only log rate limit warning if we haven't logged recently
      const now = Date.now();
      const lastWarning = lastRateLimitWarning.get(socket.id) || 0;
      if (now - lastWarning > RATE_LIMIT_WARNING_COOLDOWN) {
        logger.warn("Socket rate limit exceeded", { socketId: socket.id });
        lastRateLimitWarning.set(socket.id, now);
      }
      return;
    }

    const clientId = socketToClient.get(socket.id);
    if (!clientId) {
      const error = new ValidationError("Please join the game first");
      socket.emit("error", error.toJSON());
      return;
    }
    try {
      await callback(clientId);
    } catch (error) {
      // Handle specific error types with enhanced error objects
      if (error instanceof ValidationError) {
        socket.emit("validationError", error.toJSON());
        logger.warn("Validation error", { clientId, error: error.message });
      } else if (error instanceof PermissionError) {
        socket.emit("permissionError", error.toJSON());
        logger.warn("Permission error", { clientId, error: error.message });
      } else if (error instanceof RateLimitError) {
        socket.emit("rateLimitError", error.toJSON());
        logger.warn("Rate limit error", { clientId, error: error.message });
      } else if (error instanceof GameError) {
        socket.emit("gameError", error.toJSON());
        logger.error("Game error", { clientId, error: error.message });
      } else {
        const message = getErrorMessage(error);
        const gameError = new GameError(
          message,
          "UNKNOWN_ERROR",
          500,
          ErrorSeverity.ERROR,
          false
        );
        socket.emit("error", gameError.toJSON());
        logger.error("Unexpected error", { clientId, error: message });
      }
    }
  }


  // Helper to broadcast room state
  function broadcastRoomState() {
    const roomState = gameManager.getRoomState();
    // Add server URL for QR code
    roomState.serverUrl = getServerUrl();
    options.decorateRoomState?.(roomState);
    if (roomState.phase === "VOTING") {
      // Whose card is whose stays secret until the reveal (the order they were
      // played in gives it away too)
      roomState.revealedCards = roomState.revealedCards
        .map((card) => ({ ...card, playerId: "" }))
        .sort((a, b) => a.position - b.position);
    }
    io.emit("roomState", roomState);
  }

  // Helper to send player state
  function sendPlayerState(socketId: string, clientId: string) {
    const playerState = gameManager.getPlayerState(clientId);
    if (playerState) {
      io.to(socketId).emit("playerState", playerState);
    }
  }

  // Socket.IO event handlers
  io.on("connection", (socket: GameSocket) => {
    logger.debug("Client connected", { socketId: socket.id });

    // Send initial room state immediately so QR code shows correct URL
    broadcastRoomState();

    // Handle client ping for latency measurement
    socket.on("clientPing", () => {
      socket.emit("clientPong");
    });

    // Handle reconnection - allows client to re-register their socket with their clientId
    socket.on("reconnect", (data) => {
      try {
        const parsed = reconnectSchema.parse(data);
        const { clientId, secret } = parsed;
        claimClientId(socket.id, clientId, secret);

        // Cancel any pending disconnect timer for this client
        const existingTimer = disconnectTimers.get(clientId);
        if (existingTimer) {
          clearTimeout(existingTimer);
          disconnectTimers.delete(clientId);
          logger.debug("Cancelled disconnect timer for reconnecting client", {
            clientId,
          });
        }

        // Check if this is a player (in game) or spectator (just watching)
        const player = gameManager.getPlayer(clientId);
        const isSpectator = !player;

        if (isSpectator) {
          // Spectator reconnection - the socket is registered above
          logger.info("Spectator reconnected", {
            clientId,
            socketId: socket.id,
          });

          // Send fresh state
          broadcastRoomState();
          socket.emit("reconnectSuccess", { playerId: clientId });
        } else {
          // Player reconnection - mark as connected
          player.reconnect(); // Mark player as connected
          restoreAdminIfReturning(clientId);

          logger.info("Player reconnected", {
            clientId,
            socketId: socket.id,
            playerName: player.name,
          });

          // Check if player needs hand repair (edge case recovery)
          const currentPhase = gameManager.getCurrentPhase();
          const repaired = gameManager.repairPlayerHand(clientId);
          if (repaired) {
            logger.warn("Player hand was repaired on reconnect", {
              clientId,
              playerName: player.name,
              phase: currentPhase,
            });
          }

          // Send fresh state
          broadcastRoomState();

          // Only send player state during active game phases (when players have hands)
          // During DECK_BUILDING, there's no hand to send
          if (currentPhase !== "DECK_BUILDING") {
            sendPlayerState(socket.id, clientId);

            // Log hand size for debugging
            const playerState = gameManager.getPlayerState(clientId);
            if (playerState) {
              logger.info("Sent hand to reconnected player", {
                clientId,
                handSize: playerState.hand.length,
                phase: currentPhase,
              });
            }
          } else {
            logger.debug("Skipped sending hand during DECK_BUILDING phase", {
              clientId,
              playerName: player.name,
            });
          }

          socket.emit("reconnectSuccess", { playerId: clientId });
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Reconnection failed";
        socket.emit("error", {
          message,
          code: "RECONNECT_ERROR",
          severity: "error",
        });
        logger.error("Reconnection error", { error: message });
      }
    });

    socket.on("join", (data) => {
      try {
        const { name, clientId, secret } = joinSchema.parse(data);

        // An existing seat is checked before anything about it changes
        if (gameManager.getPlayer(clientId)) claimClientId(socket.id, clientId, secret);
        const player = gameManager.addPlayer(
          name,
          clientId,
          socket.data?.isHost !== false
        );
        restoreAdminIfReturning(clientId);
        claimClientId(socket.id, clientId, secret);

        logger.playerAction(clientId, "joined game", { name });

        broadcastRoomState();
        sendPlayerState(socket.id, clientId);

        socket.emit("joinSuccess", { playerId: clientId });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to join game";
        socket.emit("error", { message });
      }
    });

    socket.on("joinSpectator", (data) => {
      try {
        const parsed = joinSpectatorSchema.parse(data);
        const { clientId, secret } = parsed;

        // Register the spectator's socket with their actual clientId
        claimClientId(socket.id, clientId, secret);

        logger.info("Spectator joined", { clientId });

        broadcastRoomState();
        socket.emit("joinSpectatorSuccess", { spectatorId: clientId });
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Failed to join as spectator";
        socket.emit("error", { message });
      }
    });

    socket.on("adminSetAllowPlayerUploads", (data) => {
      withClientId(socket, (clientId) => {
        const parsed = adminSetAllowPlayerUploadsSchema.parse(data);
        const { allow } = parsed;

        gameManager.setAllowPlayerUploads(allow, clientId);

        broadcastRoomState();
      });
    });

    socket.on("adminSetWinTarget", (data) => {
      withClientId(socket, (clientId) => {
        const { target } = adminSetWinTargetSchema.parse(data);
        gameManager.setWinTarget(target, clientId);

        broadcastRoomState();
      });
    });

    socket.on("adminSetBoardBackground", (data) => {
      withClientId(socket, (clientId) => {
        const { imageData } = setBoardBackgroundSchema.parse(data);
        gameManager.setBoardBackgroundImage(imageData, clientId);

        broadcastRoomState();
      });
    });

    socket.on("adminSetBoardPattern", (data) => {
      withClientId(socket, (clientId) => {
        const { pattern } = setBoardPatternSchema.parse(data);
        gameManager.setBoardPattern(pattern, clientId);

        broadcastRoomState();
      });
    });

    socket.on("adminSetLanguage", (data) => {
      withClientId(socket, (clientId) => {
        const { language } = adminSetLanguageSchema.parse(data);
        gameManager.setLanguage(language, clientId);

        logger.playerAction(clientId, "set language", { language });
        broadcastRoomState();
      });
    });

    socket.on("adminSetSoundEnabled", (data) => {
      withClientId(socket, (clientId) => {
        const { enabled } = adminSetSoundEnabledSchema.parse(data);
        gameManager.setSoundEnabled(enabled, clientId);

        logger.playerAction(clientId, "set sound enabled", { enabled });
        broadcastRoomState();
      });
    });

    socket.on("uploadImage", (data) => {
      withClientId(socket, (clientId) => {
        try {
          const { imageData, uploadId, hash } = uploadImageSchema.parse(data);

          // Retry of an upload we already added: just confirm it again
          const uploadKey = uploadId ? `${clientId}:${uploadId}` : null;
          const existingCardId = uploadKey ? recentUploads.get(uploadKey) : undefined;
          if (existingCardId) {
            socket.emit("uploadImageAck", {
              success: true,
              imageId: existingCardId,
              uploadId,
            });
            return;
          }

          // The same picture is already in the deck (maybe from another player)
          const similar = hash ? gameManager.findSimilarCard(hash) : undefined;
          if (similar) {
            const he = gameManager.getRoomState().language === "he";
            const byName = gameManager.getPlayer(similar.uploadedBy)?.name;
            const message = he
              ? `התמונה הזו כבר בחפיסה${byName ? ` (הועלתה על ידי ${byName})` : ""}`
              : `This image is already in the deck${byName ? ` (uploaded by ${byName})` : ""}`;
            socket.emit("uploadImageAck", {
              success: false,
              duplicate: true,
              error: message,
              uploadId,
            });
            // Uploads without an id don't wait for the answer: show a note instead
            if (!uploadId) {
              socket.emit("validationError", {
                message,
                code: "DUPLICATE_IMAGE",
                severity: "warning",
              });
            }
            return;
          }

          const card = gameManager.uploadImage(imageData, clientId, hash);
          if (uploadKey) {
            recentUploads.set(uploadKey, card.id);
            if (recentUploads.size > MAX_RECENT_UPLOADS) {
              const oldest = recentUploads.keys().next().value;
              if (oldest !== undefined) recentUploads.delete(oldest);
            }
          }

          logger.playerAction(clientId, "uploaded image", { cardId: card.id });

          // Send the new image to all clients via incremental update
          // Include deckSize so clients can update their count without needing full roomState
          io.emit("imageAdded", {
            id: card.id,
            uploadedBy: clientId,
            imageData: card.imageData,
            deckSize: gameManager.getDeckSize(),
          });

          // No roomState broadcast needed - imageAdded provides all necessary info
          // This reduces network traffic by ~50% during bulk uploads

          // Acknowledge successful upload
          socket.emit("uploadImageAck", {
            success: true,
            imageId: card.id,
            uploadId,
          });
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : "Upload failed";
          socket.emit("uploadImageAck", {
            success: false,
            error: errorMessage,
            uploadId: (data as { uploadId?: unknown } | undefined)?.uploadId,
          });
        }
      });
    });

    socket.on("deleteImage", (data) => {
      withClientId(socket, (clientId) => {
        const { imageId } = deleteImageSchema.parse(data);
        const deleted = gameManager.deleteImage(imageId, clientId);

        if (deleted) {
          logger.playerAction(clientId, "deleted image", { imageId });

          // Send incremental delete update with deckSize for consistency with imageAdded
          // This prevents client deck size from drifting during bulk deletions
          io.emit("imageDeleted", {
            id: imageId,
            deckSize: gameManager.getDeckSize(),
          });
        }

        // No roomState broadcast needed - imageDeleted provides all necessary info
        // This reduces network traffic during bulk deletions
      });
    });

    // One message for all of them: one message per image would hit the rate limit
    socket.on("deleteMyImages", () => {
      withClientId(socket, (clientId) => {
        const deleted = gameManager.deleteImagesOf(clientId);
        logger.playerAction(clientId, "deleted all their images", { deleted });
        if (deleted > 0) broadcastRoomState();
      });
    });

    socket.on("lockDeck", () => {
      withClientId(socket, (clientId) => {
        gameManager.lockDeck(clientId);
        broadcastRoomState();
      });
    });

    socket.on("startGame", () => {
      withClientId(socket, (clientId) => {
        gameManager.startGame(clientId);

        broadcastRoomState();

        // Send updated hands to all players
        for (const [socketId, cId] of socketToClient.entries()) {
          sendPlayerState(socketId, cId);
        }

        io.emit("phaseChanged", { phase: gameManager.getCurrentPhase() });

        // Start server-side timer for storyteller phase
        const roomState = gameManager.getRoomState();
        if (roomState.phaseDuration) {
          startPhaseTimer(roomState.phaseDuration, "STORYTELLER_CHOICE");
        }

        // Acknowledge the action
        socket.emit("startGameAck", { success: true });
      });
    });

    socket.on("storytellerSubmit", (data) => {
      withClientId(socket, (clientId) => {
        const { cardId, clue } = storytellerSubmitSchema.parse(data);

        gameManager.storytellerSubmitCard(clientId, cardId, clue);

        broadcastRoomState();
        sendPlayerState(socket.id, clientId);
        io.emit("phaseChanged", { phase: gameManager.getCurrentPhase() });

        // Start server-side timer for players choice phase
        const roomState = gameManager.getRoomState();
        if (roomState.phaseDuration) {
          startPhaseTimer(roomState.phaseDuration, "PLAYERS_CHOICE");
        }

        // Acknowledge the action
        socket.emit("storytellerSubmitAck", { success: true, cardId, clue });
      });
    });

    socket.on("playerSubmitCard", (data) => {
      withClientId(socket, (clientId) => {
        const { cardId } = playerSubmitCardSchema.parse(data);

        gameManager.playerSubmitCard(clientId, cardId);

        broadcastRoomState();
        sendPlayerState(socket.id, clientId);

        // Check if phase changed (all submitted)
        const currentPhase = gameManager.getCurrentPhase();
        if (currentPhase !== "PLAYERS_CHOICE") {
          io.emit("phaseChanged", { phase: currentPhase });

          // Start voting phase timer
          const roomState = gameManager.getRoomState();
          if (currentPhase === "VOTING" && roomState.phaseDuration) {
            startPhaseTimer(roomState.phaseDuration, "VOTING");
          }
        }

        // Acknowledge the action
        socket.emit("playerSubmitCardAck", { success: true, cardId });
      });
    });

    socket.on("playerVote", (data) => {
      withClientId(socket, (clientId) => {
        const { cardId } = playerVoteSchema.parse(data);
        gameManager.playerVote(clientId, cardId);

        broadcastRoomState();
        sendPlayerState(socket.id, clientId);

        // Check if phase changed (all voted)
        const currentPhase = gameManager.getCurrentPhase();
        if (currentPhase === "REVEAL") {
          io.emit("phaseChanged", { phase: currentPhase });
          broadcastRoomState();

          // Start timer for reveal phase
          const roomState = gameManager.getRoomState();
          if (roomState.phaseDuration) {
            startPhaseTimer(roomState.phaseDuration, "REVEAL");
          }
        }

        // Acknowledge the action
        socket.emit("playerVoteAck", { success: true, cardId });
      });
    });

    socket.on("advanceRound", () => {
      withClientId(socket, (clientId) => {
        gameManager.advanceToNextRound(clientId);

        // Send updated hands
        for (const [socketId, cId] of socketToClient.entries()) {
          sendPlayerState(socketId, cId);
        }

        broadcastRoomState();
        io.emit("phaseChanged", { phase: gameManager.getCurrentPhase() });

        // Start server-side timer for new storyteller phase
        const roomState = gameManager.getRoomState();
        if (
          roomState.phaseDuration &&
          roomState.phase === "STORYTELLER_CHOICE"
        ) {
          startPhaseTimer(roomState.phaseDuration, "STORYTELLER_CHOICE");
        } else {
          clearPhaseTimer(); // Game ended
        }

        // Acknowledge the action
        socket.emit("advanceRoundAck", { success: true });
      });
    });

    // Admin force phase - skip waiting and auto-submit for inactive players
    socket.on("adminForcePhase", () => {
      withClientId(socket, (clientId) => {
        const currentPhase = gameManager.getCurrentPhase();
        let advanced = false;

        // Validate admin
        const player = gameManager.getPlayer(clientId);
        if (!player?.isAdmin) {
          socket.emit("error", {
            severity: "ERROR",
            message: "Only admin can force phase",
          });
          return;
        }

        // Force the current phase to complete
        if (currentPhase === "STORYTELLER_CHOICE") {
          advanced = gameManager.autoSubmitStoryteller();
          if (advanced) {
            clearPhaseTimer();
            const roomState = gameManager.getRoomState();
            if (roomState.phaseDuration) {
              startPhaseTimer(roomState.phaseDuration, "PLAYERS_CHOICE");
            }
          }
        } else if (currentPhase === "PLAYERS_CHOICE") {
          advanced = gameManager.autoSubmitPlayers();
          if (advanced) {
            clearPhaseTimer();
            const roomState = gameManager.getRoomState();
            if (roomState.phaseDuration) {
              startPhaseTimer(roomState.phaseDuration, "VOTING");
            }
          }
        } else if (currentPhase === "VOTING") {
          advanced = gameManager.autoVotePlayers();
          if (advanced) {
            clearPhaseTimer();
            // Start timer for reveal phase
            const roomState = gameManager.getRoomState();
            if (roomState.phaseDuration) {
              startPhaseTimer(roomState.phaseDuration, "REVEAL");
            }
          }
        }

        if (advanced) {
          broadcastRoomState();
          for (const [socketId, cId] of socketToClient.entries()) {
            sendPlayerState(socketId, cId);
          }
          io.emit("phaseChanged", { phase: gameManager.getCurrentPhase() });
          logger.info("Admin forced phase advance", {
            clientId,
            fromPhase: currentPhase,
            toPhase: gameManager.getCurrentPhase(),
          });
        }

        socket.emit("adminForcePhaseAck", { success: advanced });
      });
    });

    socket.on("adminResetGame", () => {
      withClientId(socket, (clientId) => {
        gameManager.resetGame(clientId);

        // Clear any running phase timer
        clearPhaseTimer();

        broadcastRoomState();

        for (const [socketId, cId] of socketToClient.entries()) {
          sendPlayerState(socketId, cId);
        }

        io.emit("phaseChanged", { phase: gameManager.getCurrentPhase() });

        // Acknowledge the action
        socket.emit("adminResetGameAck", { success: true });
      });
    });

    socket.on("adminNewDeck", () => {
      withClientId(socket, (clientId) => {
        gameManager.newDeck(clientId);

        // Clear any running phase timer
        clearPhaseTimer();

        broadcastRoomState();

        for (const [socketId, cId] of socketToClient.entries()) {
          sendPlayerState(socketId, cId);
        }

        io.emit("phaseChanged", { phase: gameManager.getCurrentPhase() });

        // Acknowledge the action
        socket.emit("adminNewDeckAck", { success: true });
      });
    });

    socket.on("changeName", (data) => {
      withClientId(socket, (clientId) => {
        const { newName } = changeNameSchema.parse(data);
        gameManager.changeName(clientId, newName);

        broadcastRoomState();
      });
    });

    socket.on("uploadTokenImage", (data) => {
      withClientId(socket, (clientId) => {
        const parsed = uploadTokenImageSchema.parse(data);
        const { imageData } = parsed;
        gameManager.setPlayerTokenImage(clientId, imageData);

        broadcastRoomState();
      });
    });

    socket.on("adminKickPlayer", (data) => {
      withClientId(socket, (clientId) => {
        const { targetPlayerId } = kickPlayerSchema.parse(data);

        // Find the socket for the target player and disconnect them
        let targetSocketId: string | undefined;
        for (const [socketId, playerId] of socketToClient.entries()) {
          if (playerId === targetPlayerId) {
            targetSocketId = socketId;
            break;
          }
        }

        const before = gameManager.getRoomState();
        gameManager.kickPlayer(clientId, targetPlayerId);

        // Disconnect the kicked player's socket
        if (targetSocketId) {
          const targetSocket = io.sockets.sockets.get(targetSocketId);
          if (targetSocket) {
            // Send a specific "kicked" event so client can handle redirect
            targetSocket.emit("kicked", {
              message: "You have been kicked from the game by the admin",
            });
            // Small delay to ensure event is received before disconnect
            setTimeout(() => {
              targetSocket.disconnect(true);
            }, 100);
          }
          socketToClient.delete(targetSocketId);
        }

        broadcastRoomState();
        syncAfterPlayersRemoved(before.phase, before.storytellerId);
      });
    });

    socket.on("adminUnlockDeck", () => {
      withClientId(socket, (clientId) => {
        gameManager.unlockDeck(clientId);

        broadcastRoomState();
      });
    });

    socket.on("adminPromotePlayer", (data) => {
      withClientId(socket, (clientId) => {
        const { targetPlayerId } = promotePlayerSchema.parse(data);
        gameManager.promoteToAdmin(clientId, targetPlayerId);
        adminAutoTransferredFrom = null; // an explicit choice wins

        broadcastRoomState();
      });
    });

    socket.on("leave", () => {
      try {
        const clientId = socketToClient.get(socket.id);
        if (clientId) {
          logger.info("Player/Spectator leaving", { clientId });

          // Cancel any pending disconnect timer
          const existingTimer = disconnectTimers.get(clientId);
          if (existingTimer) {
            clearTimeout(existingTimer);
            disconnectTimers.delete(clientId);
          }

          // Permanently remove player (leavePlayer will only remove if they're in players list)
          const before = gameManager.getRoomState();
          gameManager.leavePlayer(clientId);
          if (adminAutoTransferredFrom === clientId) adminAutoTransferredFrom = null;
          socketToClient.delete(socket.id);
          socketEventCounts.delete(socket.id);
          lastRateLimitWarning.delete(socket.id);

          broadcastRoomState();
          syncAfterPlayersRemoved(before.phase, before.storytellerId);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to leave game";
        socket.emit("error", { message });
      }
    });

    socket.on("disconnect", () => {
      const clientId = socketToClient.get(socket.id);
      socketToClient.delete(socket.id);
      socketSecrets.delete(socket.id);
      socketEventCounts.delete(socket.id);
      lastRateLimitWarning.delete(socket.id);
      // After a network change the phone is often back on a new connection
      // before the old one closes: the player is still here
      if (clientId && !isClientConnected(clientId)) {
        // Check if this player was admin before marking as disconnected
        const player = gameManager.getPlayer(clientId);
        const wasAdmin = player?.isAdmin || false;

        logger.info("Player disconnected - starting grace period", {
          clientId,
          socketId: socket.id,
          gracePeriodMs: wasAdmin
            ? ADMIN_DISCONNECT_GRACE_PERIOD
            : DISCONNECT_GRACE_PERIOD,
          wasAdmin,
        });

        // Mark player as disconnected immediately
        gameManager.removePlayer(clientId);

        // Set a timer to fully remove player if they don't reconnect
        const timer = setTimeout(() => {
          // Check if player reconnected (would have a new socket mapping)
          if (!isClientConnected(clientId)) {
            logger.info("Grace period expired - player did not reconnect", {
              clientId,
              wasAdmin,
            });

            // If disconnected player was admin, transfer admin to another connected player
            if (wasAdmin) {
              const transferred = gameManager.autoTransferAdmin(clientId);
              if (transferred) adminAutoTransferredFrom = clientId;
              if (transferred) {
                logger.info("Admin role auto-transferred after grace period", {
                  previousAdminId: clientId,
                });
              }
            }

            // Broadcast updated state
            broadcastRoomState();
          }

          disconnectTimers.delete(clientId);
        }, wasAdmin ? ADMIN_DISCONNECT_GRACE_PERIOD : DISCONNECT_GRACE_PERIOD);

        disconnectTimers.set(clientId, timer);

        // Broadcast state immediately to show player as disconnected
        broadcastRoomState();
      }
    });
  });

  /**
   * Restart the server-side phase timer after the game state was restored
   * (e.g. the Durable Object was evicted from memory and woke up again).
   */
  function resumePhaseTimer(): void {
    const roomState = gameManager.getRoomState();
    if (!roomState.phaseDuration || !roomState.phaseStartTime) return;
    const phase = roomState.phase;
    if (
      phase !== "STORYTELLER_CHOICE" &&
      phase !== "PLAYERS_CHOICE" &&
      phase !== "VOTING" &&
      phase !== "REVEAL"
    ) {
      return;
    }
    const elapsed = (Date.now() - roomState.phaseStartTime) / 1000;
    startPhaseTimer(Math.max(0, roomState.phaseDuration - elapsed), phase);
  }

  /** Which player (clientId) a connection belongs to, if it joined */
  function getClientId(socketId: string): string | undefined {
    return socketToClient.get(socketId);
  }

  /** Remove players who have been gone too long, keeping the round going */
  function cleanupDisconnected(maxDisconnectedMs: number): number {
    const before = gameManager.getRoomState();
    const removed = gameManager.cleanupDisconnectedPlayers(maxDisconnectedMs);
    if (removed > 0) {
      broadcastRoomState();
      syncAfterPlayersRemoved(before.phase, before.storytellerId);
    }
    return removed;
  }

  return { broadcastRoomState, resumePhaseTimer, getClientId, cleanupDisconnected };
}
