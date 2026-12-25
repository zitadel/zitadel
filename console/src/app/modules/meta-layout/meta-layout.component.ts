import { BreakpointObserver } from '@angular/cdk/layout';
import { Component, ChangeDetectionStrategy } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

@Component({
  selector: 'cnsl-meta-layout',
  templateUrl: './meta-layout.component.html',
  styleUrls: ['./meta-layout.component.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
  standalone: false,
})
export class MetaLayoutComponent {
  constructor(private breakpointObserver: BreakpointObserver) {
    this.isSmallScreen$.subscribe((small) => (this.hidden = small));
  }
  public hidden: boolean = false;
  public isSmallScreen$: Observable<boolean> = this.breakpointObserver.observe('(max-width: 1000px)').pipe(
    map((result) => {
      return result.matches;
    }),
  );
}
