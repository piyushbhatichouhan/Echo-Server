#include "relay_control.h"
#include "config.h"

namespace {
bool active = false;
uint32_t pulseStartMs = 0;
uint32_t pulseDurationMs = 0;

void writeRelayPin(bool energize) {
  const uint8_t level = (energize == RELAY_ACTIVE_HIGH) ? HIGH : LOW;
  digitalWrite(PIN_RELAY, level);
  active = energize;
}
}  // namespace

void relayInit() {
  // Set output level before enabling output driver to minimize glitching.
  writeRelayPin(false);
  pinMode(PIN_RELAY, OUTPUT);
  writeRelayPin(false);
}

void relayStartPulse(uint32_t durationMs) {
  if (active) {
    return;
  }
  pulseStartMs = millis();
  pulseDurationMs = durationMs;
  writeRelayPin(true);
}

void relayUpdate() {
  if (!active) {
    return;
  }
  if ((millis() - pulseStartMs) >= pulseDurationMs) {
    writeRelayPin(false);
  }
}

bool relayIsActive() {
  return active;
}

void relayForceOff() {
  writeRelayPin(false);
}

