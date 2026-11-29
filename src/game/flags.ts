import type { DriveEvent } from './driveSession';

export type RaceFlag = 'green' | 'yellow' | 'checkered';

/** Small race-control state machine for the live driver HUD. */
export class FlagSystem {
  private offTrackTime = 0;
  private yellowRemaining = 0;
  private finished = false;
  flag: RaceFlag = 'green';

  update(dt: number, offTrack: boolean, events: readonly DriveEvent[], sessionFinished: boolean): RaceFlag {
    if (sessionFinished) this.finished = true;
    if (this.finished) return (this.flag = 'checkered');

    this.offTrackTime = offTrack ? this.offTrackTime + Math.max(0, dt) : 0;
    const significantContact = events.some((event) => event.type === 'impact' && event.intensity >= 0.4);
    if (significantContact || this.offTrackTime >= 1.5) this.yellowRemaining = Math.max(this.yellowRemaining, significantContact ? 10 : 5);
    else this.yellowRemaining = Math.max(0, this.yellowRemaining - Math.max(0, dt));

    this.flag = this.yellowRemaining > 0 ? 'yellow' : 'green';
    return this.flag;
  }

  reset(): void {
    this.offTrackTime = 0;
    this.yellowRemaining = 0;
    this.finished = false;
    this.flag = 'green';
  }
}
