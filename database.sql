-- =========================================================
--  SnapFind - Instant Event Photo Sharing (MySQL schema)
--  Run:  mysql -u root -p < database.sql
-- =========================================================

CREATE DATABASE IF NOT EXISTS instant_photo_share
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE instant_photo_share;

-- One row per event (wedding, college fest, party...)
CREATE TABLE IF NOT EXISTS events (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  code        VARCHAR(12)  NOT NULL UNIQUE,      -- short code inside the QR link
  name        VARCHAR(150) NOT NULL,
  event_date  DATE NULL,
  pin_hash    CHAR(64)     NOT NULL,             -- photographer PIN (SHA-256)
  created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Photos uploaded by the photographer
CREATE TABLE IF NOT EXISTS photos (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  event_id      INT NOT NULL,
  filename      VARCHAR(255) NOT NULL,
  original_name VARCHAR(255),
  face_count    INT DEFAULT 0,
  uploaded_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_photos_event (event_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

-- Every face found in a photo -> 128-number face descriptor (JSON array)
CREATE TABLE IF NOT EXISTS faces (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  photo_id    INT  NOT NULL,
  descriptor  JSON NOT NULL,
  INDEX idx_faces_photo (photo_id),
  FOREIGN KEY (photo_id) REFERENCES photos(id) ON DELETE CASCADE
);

-- Guest profile created after the selfie scan
CREATE TABLE IF NOT EXISTS guests (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  event_id    INT NOT NULL,
  name        VARCHAR(100),
  phone       VARCHAR(20),
  descriptor  JSON NOT NULL,
  created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  last_seen   TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_guests_event (event_id),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

-- Which photos matched which guest
CREATE TABLE IF NOT EXISTS guest_matches (
  guest_id    INT NOT NULL,
  photo_id    INT NOT NULL,
  distance    FLOAT NOT NULL,                    -- lower = more similar
  matched_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (guest_id, photo_id),
  FOREIGN KEY (guest_id) REFERENCES guests(id) ON DELETE CASCADE,
  FOREIGN KEY (photo_id) REFERENCES photos(id) ON DELETE CASCADE
);
