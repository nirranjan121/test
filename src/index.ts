import 'reflect-metadata';
import { McpApplicationFactory } from '@nitrostack/core';
import { AppModule } from './app.module.js';
import { spawn, ChildProcess } from 'child_process';

// Set widgets dev mode to true in development to skip looking for static HTML builds on disk
if (process.env.NODE_ENV !== 'production') {
  process.env.WIDGETS_DEV_MODE = 'true';
}

let visionProcess: ChildProcess | null = null;

async function startVisionService(): Promise<void> {
  try {
    const res = await fetch('http://127.0.0.1:5001/health');
    if (res.ok) {
      console.error('[VisionBootstrap] Vision service already running on port 5001.');
      return;
    }
  } catch {
    // Proceed with spawning if health check fails
  }

  console.error('[VisionBootstrap] Starting background vision service (FastAPI) on port 5001...');
  visionProcess = spawn('python3', ['-m', 'uvicorn', 'vision_service:app', '--port', '5001', '--host', '127.0.0.1'], {
    stdio: 'ignore', // Don't clutter uvicorn log channel unless needed
    env: { ...process.env }
  });

  // Wait for health check to pass (up to 6 seconds)
  for (let i = 0; i < 12; i++) {
    await new Promise(resolve => setTimeout(resolve, 500));
    try {
      const res = await fetch('http://127.0.0.1:5001/health');
      if (res.ok) {
        console.error('[VisionBootstrap] Vision service is healthy.');
        return;
      }
    } catch {
      // Continue polling
    }
  }
  console.warn('[VisionBootstrap] Warning: Vision service health check did not pass in 6 seconds.');
}

function cleanupVisionService() {
  if (visionProcess) {
    console.error('[VisionShutdown] Terminating background vision service...');
    visionProcess.kill('SIGTERM');
    visionProcess = null;
  }
}

// Process hooks to clean up subprocess
process.on('exit', cleanupVisionService);
process.on('SIGINT', () => {
  cleanupVisionService();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanupVisionService();
  process.exit(0);
});
process.on('uncaughtException', (err) => {
  console.error('[VisionBootstrap] Uncaught Exception:', err);
  cleanupVisionService();
  process.exit(1);
});

async function bootstrap() {
  try {
    await startVisionService();
    console.error("Starting HomeCraft...");
    const app = await McpApplicationFactory.create(AppModule);
    await app.start();
  } catch (error) {
    console.error("Failed to start HomeCraft:", error);
    cleanupVisionService();
    process.exit(1);
  }
}

bootstrap();
