import { Component, Inject, ChangeDetectionStrategy } from '@angular/core';
import { MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';

export interface AddDomainDialogData {
  // canAddVerified shows the option to add the domain as verified, without DNS / HTTP verification
  canAddVerified?: boolean;
}

export interface AddDomainDialogResult {
  domain: string;
  isVerified: boolean;
}

@Component({
  selector: 'cnsl-add-domain-dialog',
  templateUrl: './add-domain-dialog.component.html',
  styleUrls: ['./add-domain-dialog.component.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
  standalone: false,
})
export class AddDomainDialogComponent {
  public newdomain: string = '';
  public isVerified: boolean = false;
  constructor(
    public dialogRef: MatDialogRef<AddDomainDialogComponent, AddDomainDialogResult | false>,
    @Inject(MAT_DIALOG_DATA) public data: AddDomainDialogData | null,
  ) {}

  public closeDialog(): void {
    this.dialogRef.close(false);
  }

  public closeDialogWithSuccess(): void {
    this.dialogRef.close({
      domain: this.newdomain,
      isVerified: !!this.data?.canAddVerified && this.isVerified,
    });
  }
}
