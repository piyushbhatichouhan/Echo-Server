#include "power_sense.h"
#include "config.h"

namespace {
PowerState lastConfirmedState = PowerState::UNKNOWN;
PowerReading latestReading{0, 0.0f, 0.0f, PowerState::UNKNOWN};

uint32_t sampleSum = 0;
uint8_t sampleCount = 0;
uint32_t lastSampleMs = 0;

void commitAverage(uint16_t avgRaw) {
  const float pinVolts =
      (static_cast<float>(avgRaw) * ADC_VREF) / static_cast<float>(ADC_MAX_COUNTS);
  const float sourceVolts = pinVolts * EXTERNAL_DIVIDER_RATIO;

  if (avgRaw >= ADC_ON_THRESHOLD) {
    lastConfirmedState = PowerState::ON;
  } else if (avgRaw <= ADC_OFF_THRESHOLD) {
    lastConfirmedState = PowerState::OFF;
  } else if (lastConfirmedState == PowerState::UNKNOWN) {
    const uint16_t midpoint = (ADC_ON_THRESHOLD + ADC_OFF_THRESHOLD) / 2;
    lastConfirmedState = (avgRaw >= midpoint) ? PowerState::ON : PowerState::OFF;
  }

  latestReading = PowerReading{avgRaw, pinVolts, sourceVolts, lastConfirmedState};
}
}  // namespace

void powerSenseInit() {
  pinMode(PIN_POWER_SENSE, INPUT);
  lastConfirmedState = PowerState::UNKNOWN;

  // Perform one initial averaged read on boot so state is valid immediately.
  uint32_t initialSum = 0;
  for (uint8_t i = 0; i < ADC_SAMPLE_COUNT; ++i) {
    initialSum += analogRead(PIN_POWER_SENSE);
    delay(2);
  }
  commitAverage(static_cast<uint16_t>(initialSum / ADC_SAMPLE_COUNT));

  sampleSum = 0;
  sampleCount = 0;
  lastSampleMs = millis();
}

void powerSenseUpdate() {
  const uint32_t now = millis();
  if ((now - lastSampleMs) < ADC_SAMPLE_INTERVAL_MS) {
    return;
  }
  lastSampleMs = now;

  sampleSum += analogRead(PIN_POWER_SENSE);
  sampleCount++;

  if (sampleCount >= ADC_SAMPLE_COUNT) {
    commitAverage(static_cast<uint16_t>(sampleSum / sampleCount));
    sampleSum = 0;
    sampleCount = 0;
  }
}

PowerReading powerSenseCurrent() {
  return latestReading;
}

const char* powerStateToString(PowerState state) {
  switch (state) {
    case PowerState::ON:
      return "ON";
    case PowerState::OFF:
      return "OFF";
    case PowerState::UNKNOWN:
    default:
      return "UNKNOWN";
  }
}
