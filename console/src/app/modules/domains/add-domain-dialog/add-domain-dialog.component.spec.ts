import { ComponentFixture, TestBed, waitForAsync } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';

import { AddDomainDialogComponent, AddDomainDialogData } from './add-domain-dialog.component';

describe('AddDomainDialogComponent', () => {
  let component: AddDomainDialogComponent;
  let fixture: ComponentFixture<AddDomainDialogComponent>;
  let dialogRef: { close: jasmine.Spy };

  const setup = (data: AddDomainDialogData) => {
    dialogRef = { close: jasmine.createSpy('close') };
    TestBed.configureTestingModule({
      declarations: [AddDomainDialogComponent],
      providers: [
        { provide: MatDialogRef, useValue: dialogRef },
        { provide: MAT_DIALOG_DATA, useValue: data },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AddDomainDialogComponent);
    component = fixture.componentInstance;
  };

  it('should create', waitForAsync(() => {
    setup({});
    expect(component).toBeTruthy();
  }));

  it('should return the domain as verified if allowed and selected', waitForAsync(() => {
    setup({ canAddVerified: true });
    component.newdomain = 'example.com';
    component.isVerified = true;
    component.closeDialogWithSuccess();
    expect(dialogRef.close).toHaveBeenCalledWith({ domain: 'example.com', isVerified: true });
  }));

  it('should never return the domain as verified if not allowed', waitForAsync(() => {
    setup({ canAddVerified: false });
    component.newdomain = 'example.com';
    component.isVerified = true;
    component.closeDialogWithSuccess();
    expect(dialogRef.close).toHaveBeenCalledWith({ domain: 'example.com', isVerified: false });
  }));
});
