import { Component, Input, ChangeDetectionStrategy } from '@angular/core';

@Component({
  selector: 'cnsl-detail-layout',
  templateUrl: './detail-layout.component.html',
  styleUrls: ['./detail-layout.component.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
  standalone: false,
})
export class DetailLayoutComponent {
  @Input() hasBackButton: boolean = true;
  @Input() title: string | null = '';
  @Input() description: string | null = '';
}
