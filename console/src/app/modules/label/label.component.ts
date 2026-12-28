import { Component, ChangeDetectionStrategy } from '@angular/core';

@Component({
  selector: 'cnsl-label',
  templateUrl: './label.component.html',
  styleUrls: ['./label.component.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
  standalone: false,
})
export class LabelComponent {
  constructor() {}
}
